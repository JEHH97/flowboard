import { and, desc, eq, sql } from "drizzle-orm";
import type {
  ActivityAction,
  ActivityEntityType,
  ActivityEntry,
  ActivityMetadata,
  ActivityPage,
  BoardMutationEvent,
} from "@flowboard/shared";
import { db, type Executor } from "../../platform/db/index.js";
import { boardActivity, users } from "../../platform/db/schema.js";
import { badRequest } from "../../platform/errors.js";
import { enqueueWebhookDeliveries } from "../webhooks/service.js";
import {
  allocateBoardSeq,
  sequencedEvent,
  type RealtimeHub,
} from "../../platform/realtime/hub.js";

export interface RecordActivityInput {
  boardId: string;
  actorId: string | null;
  entityType: ActivityEntityType;
  entityId: string;
  action: ActivityAction;
  metadata: ActivityMetadata;
  /** Seq reserved for the activity.created event (mutation seq + 1). */
  seq: number;
}

type ActivityRow = typeof boardActivity.$inferSelect;

export function toActivityEntry(row: ActivityRow): ActivityEntry {
  return {
    id: row.id,
    boardId: row.boardId,
    actorId: row.actorId,
    actorName: row.actorName,
    entityType: row.entityType as ActivityEntityType,
    entityId: row.entityId,
    action: row.action as ActivityAction,
    metadata: row.metadata ?? {},
    seq: row.seq,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Writes the activity row inside the mutation transaction. A rollback
 * therefore leaves no phantom entry, and the row only becomes visible
 * when the mutation itself commits. The actor's display name is
 * snapshotted so history renders without joins and survives renames.
 */
export async function recordActivity(
  executor: Executor,
  input: RecordActivityInput,
): Promise<ActivityEntry> {
  let actorName: string | null = null;
  if (input.actorId) {
    const [actor] = await executor
      .select({ displayName: users.displayName })
      .from(users)
      .where(eq(users.id, input.actorId))
      .limit(1);
    actorName = actor?.displayName ?? null;
  }
  const [row] = await executor
    .insert(boardActivity)
    .values({ ...input, actorName })
    .returning();
  if (!row) throw new Error("Could not record activity");
  const entry = toActivityEntry(row);
  await enqueueWebhookDeliveries(executor, input.boardId, input.action, {
    activity: entry as unknown as Record<string, unknown>,
  }).catch(() => undefined);
  return entry;
}

/**
 * Publishes a mutation event followed immediately by its
 * activity.created event. Both seqs were reserved as one consecutive
 * block inside the transaction, so clients see mutation at N and
 * activity at N + 1 with no gap; a client that misses either resyncs
 * from the snapshot exactly as in Phase 2.
 */
export async function publishMutationWithActivity(
  realtime: RealtimeHub,
  boardId: string,
  seq: number,
  actorId: string | null,
  mutation: BoardMutationEvent,
  activity: ActivityEntry | null,
): Promise<void> {
  await realtime.publish(sequencedEvent(boardId, seq, actorId, mutation));
  if (activity)
    await realtime.publish(
      sequencedEvent(boardId, seq + 1, actorId, {
        type: "activity.created",
        activity,
      }),
    );
}

/**
 * A mutation event plus its optional activity entry, before sequence
 * allocation. Phase 3f automations produce a variable number of
 * effects inside one transaction, so callers collect pending
 * mutations first and finalise them as one consecutive seq block:
 * clients still see every event with no gaps, in execution order.
 */
export interface PendingMutation {
  event: BoardMutationEvent;
  activity?: Omit<RecordActivityInput, "seq">;
}

export interface FinalizedMutation {
  seq: number;
  event: BoardMutationEvent;
  activity: ActivityEntry | null;
}

export async function finalizePendingMutations(
  executor: Executor,
  boardId: string,
  pending: PendingMutation[],
): Promise<FinalizedMutation[]> {
  if (pending.length === 0) return [];
  const total = pending.reduce(
    (sum, entry) => sum + 1 + (entry.activity ? 1 : 0),
    0,
  );
  let seq = await allocateBoardSeq(executor, boardId, total);
  if (seq === null) throw badRequest("Board not found");
  const finalized: FinalizedMutation[] = [];
  for (const entry of pending) {
    const mutationSeq = seq;
    seq += 1;
    let activity: ActivityEntry | null = null;
    if (entry.activity) {
      activity = await recordActivity(executor, {
        ...entry.activity,
        seq,
      });
      seq += 1;
    }
    finalized.push({ seq: mutationSeq, event: entry.event, activity });
  }
  return finalized;
}

/** Publishes finalized mutations in order, activity right after each. */
export async function publishFinalizedMutations(
  realtime: RealtimeHub,
  boardId: string,
  actorId: string | null,
  finalized: FinalizedMutation[],
): Promise<void> {
  for (const entry of finalized)
    await publishMutationWithActivity(
      realtime,
      boardId,
      entry.seq,
      actorId,
      entry.event,
      entry.activity,
    );
}

interface ActivityCursor {
  createdAt: string;
  id: string;
}

export function encodeActivityCursor(entry: ActivityEntry): string {
  const cursor: ActivityCursor = { createdAt: entry.createdAt, id: entry.id };
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function decodeActivityCursor(raw: string): ActivityCursor {
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    ) as Partial<ActivityCursor>;
    if (
      typeof parsed.createdAt !== "string" ||
      Number.isNaN(Date.parse(parsed.createdAt)) ||
      typeof parsed.id !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(parsed.id)
    )
      throw new Error("bad cursor");
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch {
    throw badRequest("Invalid activity cursor");
  }
}

/**
 * Newest-first page of board activity. Ordering is (created_at, id)
 * descending and the cursor carries both, so entries created in the
 * same instant paginate without duplicates or skips.
 */
export async function listActivity(input: {
  boardId: string;
  limit: number;
  cursor?: string;
  cardId?: string;
}): Promise<ActivityPage> {
  const conditions = [eq(boardActivity.boardId, input.boardId)];
  if (input.cardId) {
    // Card history includes its comments and checklist items: those
    // entries carry the card id in metadata (their entity is the
    // comment / item itself).
    conditions.push(
      sql`(
        (${boardActivity.entityType} = 'card' AND ${boardActivity.entityId} = ${input.cardId}::uuid)
        OR (${boardActivity.entityType} IN ('comment', 'checklist', 'automation', 'attachment', 'dependency', 'custom_field') AND ${boardActivity.metadata} ->> 'cardId' = ${input.cardId})
      )`,
    );
  }
  if (input.cursor) {
    const cursor = decodeActivityCursor(input.cursor);
    conditions.push(
      sql`(${boardActivity.createdAt}, ${boardActivity.id}) < (${new Date(cursor.createdAt)}, ${cursor.id}::uuid)`,
    );
  }
  const rows = await db
    .select()
    .from(boardActivity)
    .where(and(...conditions))
    .orderBy(desc(boardActivity.createdAt), desc(boardActivity.id))
    .limit(input.limit + 1);
  const items = rows.slice(0, input.limit).map(toActivityEntry);
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      rows.length > input.limit && last ? encodeActivityCursor(last) : null,
  };
}
