import { and, desc, eq, isNull, lt, sql } from "drizzle-orm";
import type { NotificationRecord, NotificationType } from "@flowboard/shared";
import { db, type Executor } from "../../platform/db/index.js";
import { memberships, notifications, users } from "../../platform/db/schema.js";
import type { RealtimeHub } from "../../platform/realtime/hub.js";
import { badRequest } from "../../platform/errors.js";

export interface NotifyInput {
  userId: string;
  boardId?: string | null;
  cardId?: string | null;
  actorId?: string | null;
  type: NotificationType;
  title: string;
  body?: string;
  groupKey: string;
  dedupeKey?: string | null;
}

function toRecord(row: typeof notifications.$inferSelect): NotificationRecord {
  return {
    id: row.id,
    userId: row.userId,
    boardId: row.boardId,
    cardId: row.cardId,
    actorId: row.actorId,
    actorName: row.actorName,
    type: row.type as NotificationType,
    title: row.title,
    body: row.body,
    groupKey: row.groupKey,
    count: row.count,
    readAt: row.readAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Creates or folds a notification into an unread group. Grouping is the
 * anti-spam contract: repeated comments on one card become one centre row
 * with a count, while dedupe keys make due-date generation idempotent.
 * Callers pass their mutation transaction so the notice commits with it.
 */
export async function notify(
  executor: Executor,
  input: NotifyInput,
): Promise<NotificationRecord | null> {
  if (input.actorId && input.actorId === input.userId) return null;
  if (input.boardId) {
    const [member] = await executor
      .select({ userId: memberships.userId })
      .from(memberships)
      .where(
        and(
          eq(memberships.boardId, input.boardId),
          eq(memberships.userId, input.userId),
        ),
      )
      .limit(1);
    if (!member) return null;
  }
  const [actor] = input.actorId
    ? await executor
        .select({ displayName: users.displayName })
        .from(users)
        .where(eq(users.id, input.actorId))
        .limit(1)
    : [];
  if (input.dedupeKey) {
    const [existing] = await executor
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, input.userId),
          eq(notifications.dedupeKey, input.dedupeKey),
        ),
      )
      .limit(1);
    if (existing) return toRecord(existing);
  }
  const [grouped] = await executor
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, input.userId),
        eq(notifications.groupKey, input.groupKey),
        isNull(notifications.readAt),
      ),
    )
    .orderBy(desc(notifications.updatedAt))
    .limit(1)
    .for("update");
  if (grouped && !input.dedupeKey) {
    const [updated] = await executor
      .update(notifications)
      .set({
        title: input.title,
        body: input.body ?? grouped.body,
        actorId: input.actorId ?? null,
        actorName: actor?.displayName ?? null,
        count: sql`${notifications.count} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(notifications.id, grouped.id))
      .returning();
    return updated ? toRecord(updated) : null;
  }
  const [created] = await executor
    .insert(notifications)
    .values({
      userId: input.userId,
      boardId: input.boardId ?? null,
      cardId: input.cardId ?? null,
      actorId: input.actorId ?? null,
      actorName: actor?.displayName ?? null,
      type: input.type,
      title: input.title,
      body: input.body ?? "",
      groupKey: input.groupKey,
      dedupeKey: input.dedupeKey ?? null,
    })
    .onConflictDoNothing()
    .returning();
  return created ? toRecord(created) : null;
}

export async function notifyMany(
  executor: Executor,
  userIds: Iterable<string>,
  input: Omit<NotifyInput, "userId">,
): Promise<NotificationRecord[]> {
  const records: NotificationRecord[] = [];
  for (const userId of new Set(userIds)) {
    const record = await notify(executor, { ...input, userId });
    if (record) records.push(record);
  }
  return records;
}

export async function publishNotifications(
  realtime: RealtimeHub,
  records: NotificationRecord[],
): Promise<void> {
  await Promise.all(
    records.map((notification) =>
      realtime.publishUser(notification.userId, {
        v: 2,
        type: "notification.created",
        notification,
      }),
    ),
  );
}

export async function listNotifications(
  userId: string,
  limit = 30,
  cursor?: string,
) {
  const bounded = Math.min(100, Math.max(1, limit));
  const conditions = [eq(notifications.userId, userId)];
  if (cursor) {
    // A malformed cursor is a client error (400), never a Postgres
    // cast failure (500) or a silently ignored page boundary.
    const decoded = Buffer.from(cursor, "base64url").toString("utf8");
    const [updatedAt, id, ...rest] = decoded.split("|");
    const when = updatedAt ? new Date(updatedAt) : null;
    if (
      rest.length ||
      !when ||
      Number.isNaN(when.getTime()) ||
      !id ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      )
    )
      throw badRequest("Invalid notifications cursor");
    conditions.push(
      sql`(${notifications.updatedAt}, ${notifications.id}) < (${when}, ${id}::uuid)`,
    );
  }
  const rows = await db
    .select()
    .from(notifications)
    .where(and(...conditions))
    .orderBy(desc(notifications.updatedAt), desc(notifications.id))
    .limit(bounded + 1);
  const page = rows.slice(0, bounded);
  const [unreadRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  const last = page.at(-1);
  return {
    items: page.map(toRecord),
    unread: unreadRow?.count ?? 0,
    nextCursor:
      rows.length > bounded && last
        ? Buffer.from(`${last.updatedAt.toISOString()}|${last.id}`).toString(
            "base64url",
          )
        : null,
  };
}

export async function markNotificationRead(userId: string, id: string) {
  const [row] = await db
    .update(notifications)
    .set({ readAt: new Date(), updatedAt: new Date() })
    .where(and(eq(notifications.id, id), eq(notifications.userId, userId)))
    .returning();
  return row ? toRecord(row) : null;
}

export async function markAllNotificationsRead(userId: string) {
  await db
    .update(notifications)
    .set({ readAt: new Date(), updatedAt: new Date() })
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
}

export async function pruneNotifications(retentionDays = 180) {
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000);
  await db
    .delete(notifications)
    .where(
      and(
        lt(notifications.updatedAt, cutoff),
        sql`${notifications.readAt} is not null`,
      ),
    );
}
