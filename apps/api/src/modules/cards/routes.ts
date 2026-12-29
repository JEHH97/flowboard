import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  createCardSchema,
  moveCardSchema,
  updateCardSchema,
} from "@flowboard/shared";
import { db, type Executor } from "../../platform/db/index.js";
import {
  boards,
  cards,
  columns,
  memberships,
  users,
  workspaces,
} from "../../platform/db/schema.js";
import { DEMO_SANDBOX_MAX_CARDS } from "../../platform/demo-account.js";
import type { ApiConfig } from "../../platform/config.js";
import { removeStoredAttachmentFiles } from "../../platform/attachments.js";
import { ApiError } from "../../platform/errors.js";
import {
  archivedCardConflict,
  archivedColumnConflict,
  conflict,
  notFound,
} from "../../platform/errors.js";
import {
  authenticate,
  parseBody,
  requireRole,
  userId,
} from "../../platform/http/helpers.js";
import {
  moveCard,
  nextCardOrder,
  resolveLabelIds,
  setCardLabels,
  withLabels,
} from "./service.js";
import {
  finalizePendingMutations,
  publishFinalizedMutations,
  publishMutationWithActivity,
  recordActivity,
  type PendingMutation,
} from "../activity/service.js";
import { runAutomations } from "../automations/service.js";
import { deleteCardPermanently } from "../archive/service.js";
import {
  allocateBoardSeq,
  type RealtimeHub,
} from "../../platform/realtime/hub.js";
import { notify, publishNotifications } from "../notifications/service.js";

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
  config: ApiConfig,
  realtime: RealtimeHub,
) {
  app.post("/boards/:boardId/cards", authenticate, async (request, reply) => {
    const { boardId } = request.params as { boardId: string };
    const parsed = parseBody(createCardSchema, request.body, "Invalid card");
    const actor = userId(request);
    await requireRole(actor, boardId, "create");
    const { card, events, automations, notifications } = await db.transaction(
      async (tx) => {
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
        const [account] = await tx
          .select({ demoExpiresAt: users.demoExpiresAt })
          .from(users)
          .where(eq(users.id, actor))
          .limit(1);
        if (account?.demoExpiresAt) {
          const [owned] = await tx
            .select({ count: sql<number>`count(*)::int` })
            .from(cards)
            .innerJoin(columns, eq(columns.id, cards.columnId))
            .innerJoin(boards, eq(boards.id, columns.boardId))
            .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
            .where(eq(workspaces.ownerId, actor));
          if ((owned?.count ?? 0) >= DEMO_SANDBOX_MAX_CARDS)
            throw new ApiError(
              403,
              "DEMO_SANDBOX_LIMIT",
              `Demo sandboxes hold at most ${DEMO_SANDBOX_MAX_CARDS} cards. Delete some or sign in again for a fresh demo.`,
            );
        }
        await assertAssignee(tx, boardId, parsed.assigneeId);
        const labelIds = await resolveLabelIds(tx, boardId, parsed.labels);
        const [created] = await tx
          .insert(cards)
          .values({
            columnId: parsed.columnId,
            title: parsed.title,
            description: parsed.description,
            assigneeId: parsed.assigneeId,
            priority: parsed.priority ?? "none",
            startDate: parsed.startDate ? new Date(parsed.startDate) : null,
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
        const finalCard = run.card ?? card;
        const notification = finalCard.assigneeId
          ? await notify(tx, {
              userId: finalCard.assigneeId,
              boardId,
              cardId: finalCard.id,
              actorId: actor,
              type: "assigned",
              title: "Card assigned to you",
              body: finalCard.title,
              groupKey: `assigned:${finalCard.id}`,
            })
          : null;
        return {
          card: finalCard,
          events,
          automations: run.effects,
          notifications: notification ? [notification] : [],
        };
      },
    );
    await publishFinalizedMutations(realtime, boardId, actor, events);
    await publishNotifications(realtime, notifications);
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
    const { updated, seq, activity, notifications } = await db.transaction(
      async (tx) => {
        const [existing] = await tx
          .select({
            id: cards.id,
            version: cards.version,
            title: cards.title,
            description: cards.description,
            assigneeId: cards.assigneeId,
            priority: cards.priority,
            startDate: cards.startDate,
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
          throw conflict(
            "Card changed elsewhere. Reopen it to see the latest.",
          );
        await assertAssignee(tx, boardId, parsed.assigneeId);
        const labelIds =
          parsed.labels === undefined
            ? undefined
            : await resolveLabelIds(tx, boardId, parsed.labels);
        const { dueDate, startDate, ...patch } = parsed;
        const nextStart =
          startDate === undefined
            ? existing.startDate
            : startDate
              ? new Date(startDate)
              : null;
        const nextDue =
          dueDate === undefined
            ? existing.dueDate
            : dueDate
              ? new Date(dueDate)
              : null;
        if (nextStart && nextDue && nextStart > nextDue)
          throw conflict("Start date must be before due date");
        delete patch.labels;
        delete patch.version;
        const [row] = await tx
          .update(cards)
          .set({
            ...patch,
            ...(dueDate !== undefined
              ? { dueDate: dueDate ? new Date(dueDate) : null }
              : {}),
            ...(startDate !== undefined
              ? { startDate: startDate ? new Date(startDate) : null }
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
        if (
          parsed.priority !== undefined &&
          parsed.priority !== existing.priority
        )
          changedFields.push("priority");
        if (startDate !== undefined) changedFields.push("startDate");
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
        const notification =
          changedFields.includes("assignee") && updated.assigneeId
            ? await notify(tx, {
                userId: updated.assigneeId,
                boardId,
                cardId: updated.id,
                actorId: actor,
                type: "assigned",
                title: "Card assigned to you",
                body: updated.title,
                groupKey: `assigned:${updated.id}`,
              })
            : null;
        return {
          updated,
          seq,
          activity,
          notifications: notification ? [notification] : [],
        };
      },
    );
    // Full card, not a patch: clients apply it incrementally as-is.
    await publishMutationWithActivity(
      realtime,
      boardId,
      seq,
      actor,
      { type: "card.updated", card: updated },
      activity,
    );
    await publishNotifications(realtime, notifications);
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
      const { seq, activity, storageKeys } = await deleteCardPermanently(
        boardId,
        cardId,
        actor,
      );
      await removeStoredAttachmentFiles(
        config.uploadDir,
        storageKeys,
        request.log,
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
