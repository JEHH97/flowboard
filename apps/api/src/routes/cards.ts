import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  createCardSchema,
  moveCardSchema,
  updateCardSchema,
} from "@flowboard/shared";
import { db, type Executor } from "../db/index.js";
import { cards, columns, memberships } from "../db/schema.js";
import { conflict, notFound } from "../errors.js";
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
  allocateBoardSeq,
  sequencedEvent,
  type RealtimeHub,
} from "../services/realtime.js";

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

export function registerCardRoutes(
  app: FastifyInstance,
  realtime: RealtimeHub,
) {
  app.post("/boards/:boardId/cards", authenticate, async (request, reply) => {
    const { boardId } = request.params as { boardId: string };
    const parsed = parseBody(createCardSchema, request.body, "Invalid card");
    const actor = userId(request);
    await requireRole(actor, boardId, "create");
    const { card, seq } = await db.transaction(async (tx) => {
      const [column] = await tx
        .select({ id: columns.id })
        .from(columns)
        .where(
          and(eq(columns.id, parsed.columnId), eq(columns.boardId, boardId)),
        )
        .limit(1)
        .for("update");
      if (!column) throw notFound("Column not found");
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
      const seq = await allocateBoardSeq(tx, boardId);
      if (seq === null) throw notFound("Board not found");
      return { card, seq };
    });
    await realtime.publish(
      sequencedEvent(boardId, seq, actor, { type: "card.created", card }),
    );
    return reply.code(201).send(card);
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
    const { updated, seq } = await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: cards.id, version: cards.version })
        .from(cards)
        .innerJoin(columns, eq(cards.columnId, columns.id))
        .where(and(eq(cards.id, cardId), eq(columns.boardId, boardId)))
        .limit(1)
        .for("update");
      if (!existing) throw notFound("Card not found");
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
      const seq = await allocateBoardSeq(tx, boardId);
      if (seq === null) throw notFound("Board not found");
      return { updated, seq };
    });
    // Full card, not a patch: clients apply it incrementally as-is.
    await realtime.publish(
      sequencedEvent(boardId, seq, actor, {
        type: "card.updated",
        card: updated,
      }),
    );
    return updated;
  });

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
      const seq = await db.transaction(async (tx) => {
        const [existing] = await tx
          .select({ id: cards.id })
          .from(cards)
          .innerJoin(columns, eq(cards.columnId, columns.id))
          .where(and(eq(cards.id, cardId), eq(columns.boardId, boardId)))
          .limit(1)
          .for("update");
        if (!existing) throw notFound("Card not found");
        await tx.delete(cards).where(eq(cards.id, cardId));
        const seq = await allocateBoardSeq(tx, boardId);
        if (seq === null) throw notFound("Board not found");
        return seq;
      });
      await realtime.publish(
        sequencedEvent(boardId, seq, actor, { type: "card.deleted", cardId }),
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
      const { card, ordering, seq } = await moveCard(boardId, cardId, parsed);
      await realtime.publish(
        sequencedEvent(boardId, seq, actor, {
          type: "card.moved",
          card,
          ordering,
        }),
      );
      return card;
    },
  );
}
