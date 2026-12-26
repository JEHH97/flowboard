import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  createCardSchema,
  moveCardSchema,
  updateCardSchema,
} from "@flowboard/shared";
import { db, type Executor } from "../db/index.js";
import { cards, columns, memberships, users } from "../db/schema.js";
import {
  archivedCardConflict,
  archivedColumnConflict,
  conflict,
  notFound,
} from "../errors.js";
import {
  authenticate,
  parseBody,
  requireRole,
  userId,
} from "../http/helpers.js";
import {
  moveCard,
  nextCardOrder,
  resolveLabelIds,
  setCardLabels,
  withLabels,
} from "../services/cards.js";
import {
  finalizePendingMutations,
  publishFinalizedMutations,
  publishMutationWithActivity,
  recordActivity,
  type PendingMutation,
} from "../services/activity.js";
import { runAutomations } from "../services/automations.js";
import { deleteCardPermanently } from "../services/archive.js";
import { allocateBoardSeq, type RealtimeHub } from "../services/realtime.js";

async function assertAssignee(
  executor: Executor,
  boardId: string,
  assigneeId: string | null | undefined,
) {
  if (!assigneeId) return;
  const [member] = await executor
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(
      and(eq(memberships.boardId, boardId), eq(memberships.userId, assigneeId)),
    )
    .limit(1);
  if (!member) throw notFound("Assignee not found");
}

async function assigneeName(
  executor: Executor,
  assigneeId: string | null | undefined,
): Promise<string | null> {
  if (!assigneeId) return null;
  const [assignee] = await executor
    .select({ displayName: users.displayName })
    .from(users)
    .where(eq(users.id, assigneeId))
    .limit(1);
  return assignee?.displayName ?? null;
}

export function registerCardRoutes(
  app: FastifyInstance,
  realtime: RealtimeHub,
) {
  app.post("/boards/:boardId/cards", authenticate, async (request, reply) => {
    const { boardId } = request.params as { boardId: string };
    const parsed = parseBody(createCardSchema, request.body, "Invalid card");
    const actor = userId(request);
    await requireRole(actor, boardId, "create");
    const { card, events, automations } = await db.transaction(async (tx) => {
      const [column] = await tx
        .select({
          id: columns.id,
          name: columns.name,
          archivedAt: columns.archivedAt,
        })
        .from(columns)
        .where(
          and(eq(columns.id, parsed.columnId), eq(columns.boardId, boardId)),
        )
        .limit(1)
        .for("update");
      if (!column) throw notFound("Column not found");
      if (column.archivedAt) throw archivedColumnConflict();
      await assertAssignee(tx, boardId, parsed.assigneeId);
      const labelIds = await resolveLabelIds(tx, boardId, parsed.labels);
      const [created] = await tx
        .insert(cards)
        .values({
          columnId: parsed.columnId,
          title: parsed.title,
          description: parsed.description,
          assigneeId: parsed.assigneeId,
          dueDate: parsed.dueDate ? new Date(parsed.dueDate) : null,
          order: await nextCardOrder(tx, parsed.columnId),
        })
        .returning();
      if (!created) throw new Error("Could not create card");
      await setCardLabels(tx, created.id, labelIds);
      const card = await withLabels(tx, created);
      const pending: PendingMutation[] = [
        {
          event: { type: "card.created", card },
          activity: {
            boardId,
            actorId: actor,
            entityType: "card",
            entityId: card.id,
            action: "card.created",
            metadata: {
              title: card.title,
              columnId: column.id,
              columnName: column.name,
              assigneeName: await assigneeName(tx, card.assigneeId),
            },
          },
        },
      ];
      // Phase 3f: a new card enters its column, so entered-column
      // rules run in this same transaction.
      const run = await runAutomations(tx, {
        boardId,
        actorId: actor,
        cardId: card.id,
        event: { type: "card.entered_column", columnId: column.id },
      });
      pending.push(...run.pending);
      const events = await finalizePendingMutations(tx, boardId, pending);
      return {
        card: run.card ?? card,
        events,
        automations: run.effects,
      };
    });
    await publishFinalizedMutations(realtime, boardId, actor, events);
    return reply.code(201).send({ ...card, automations });
  });

  app.patch("/boards/:boardId/cards/:cardId", authenticate, async (request) => {
    const { boardId, cardId } = request.params as {
      boardId: string;
      cardId: string;
    };
    const parsed = parseBody(
      updateCardSchema,
      request.body,
      "Invalid card update",
    );
    const actor = userId(request);
    await requireRole(actor, boardId, "update");
    const { updated, seq, activity } = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({
          id: cards.id,
          version: cards.version,
          title: cards.title,
          description: cards.description,
          assigneeId: cards.assigneeId,
          dueDate: cards.dueDate,
          columnId: cards.columnId,
          columnName: columns.name,
          archivedAt: cards.archivedAt,
          columnArchivedAt: columns.archivedAt,
        })
        .from(cards)
        .innerJoin(columns, eq(cards.columnId, columns.id))
        .where(and(eq(cards.id, cardId), eq(columns.boardId, boardId)))
        .limit(1)
        .for("update");
      if (!existing) throw notFound("Card not found");
      if (existing.archivedAt || existing.columnArchivedAt)
        throw archivedCardConflict();
      if (parsed.version !== undefined && parsed.version !== existing.version)
        throw conflict("Card changed elsewhere. Reopen it to see the latest.");
      await assertAssignee(tx, boardId, parsed.assigneeId);
      const labelIds =
        parsed.labels === undefined
          ? undefined
          : await resolveLabelIds(tx, boardId, parsed.labels);
      const { dueDate, ...patch } = parsed;
      delete patch.labels;
      delete patch.version;
      const [row] = await tx
        .update(cards)
        .set({
          ...patch,
          ...(dueDate !== undefined
            ? { dueDate: dueDate ? new Date(dueDate) : null }
            : {}),
          version: sql`${cards.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(cards.id, cardId))
        .returning();
      if (!row) throw notFound("Card not found");
      if (labelIds !== undefined) await setCardLabels(tx, cardId, labelIds);
      const updated = await withLabels(tx, row);
      const changedFields: string[] = [];
      if (parsed.title !== undefined && parsed.title !== existing.title)
        changedFields.push("title");
      if (
        parsed.description !== undefined &&
        (parsed.description ?? null) !== existing.description
      )
        changedFields.push("description");
      if (
        parsed.assigneeId !== undefined &&
        parsed.assigneeId !== existing.assigneeId
      )
        changedFields.push("assignee");
      if (
        dueDate !== undefined &&
        (dueDate ? new Date(dueDate).getTime() : null) !==
          (existing.dueDate ? existing.dueDate.getTime() : null)
      )
        changedFields.push("dueDate");
      if (parsed.labels !== undefined) changedFields.push("labels");
      const seq = await allocateBoardSeq(tx, boardId, 2);
      if (seq === null) throw notFound("Board not found");
      const activity = await recordActivity(tx, {
        boardId,
        actorId: actor,
        entityType: "card",
        entityId: updated.id,
        action: "card.updated",
        metadata: {
          title: updated.title,
          previousTitle: existing.title,
          columnId: existing.columnId,
          columnName: existing.columnName,
          changedFields,
          assigneeName: changedFields.includes("assignee")
            ? await assigneeName(tx, updated.assigneeId)
            : null,
        },
        seq: seq + 1,
      });
      return { updated, seq, activity };
    });
    // Full card, not a patch: clients apply it incrementally as-is.
    await publishMutationWithActivity(
      realtime,
      boardId,
      seq,
      actor,
      { type: "card.updated", card: updated },
      activity,
    );
    return updated;
  });

  // Permanent deletion only: active cards answer 409 (archive
  // first), archived cards are deleted for good with their comments
  // and checklist, and card.deleted is the event/activity for it.
  app.delete(
    "/boards/:boardId/cards/:cardId",
    authenticate,
    async (request, reply) => {
      const { boardId, cardId } = request.params as {
        boardId: string;
        cardId: string;
      };
      const actor = userId(request);
      await requireRole(actor, boardId, "delete");
      const { seq, activity } = await deleteCardPermanently(
        boardId,
        cardId,
        actor,
      );
      await publishMutationWithActivity(
        realtime,
        boardId,
        seq,
        actor,
        { type: "card.deleted", cardId },
        activity,
      );
      return reply.code(204).send();
    },
  );

  app.patch(
    "/boards/:boardId/cards/:cardId/move",
    authenticate,
    async (request) => {
      const { boardId, cardId } = request.params as {
        boardId: string;
        cardId: string;
      };
      const parsed = parseBody(
        moveCardSchema,
        request.body,
        "Invalid position",
      );
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const { card, events, automations } = await moveCard(
        boardId,
        cardId,
        parsed,
        actor,
      );
      await publishFinalizedMutations(realtime, boardId, actor, events);
      return { ...card, automations };
    },
  );
}
