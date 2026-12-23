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
import { publish } from "../services/realtime.js";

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

export function registerCardRoutes(app: FastifyInstance) {
  app.post("/boards/:boardId/cards", authenticate, async (request, reply) => {
    const { boardId } = request.params as { boardId: string };
    const parsed = parseBody(createCardSchema, request.body, "Invalid card");
    await requireRole(userId(request), boardId, "create");
    const card = await db.transaction(async (tx) => {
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
      return withLabels(tx, created);
    });
    publish(boardId, { type: "card.created", card });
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
    await requireRole(userId(request), boardId, "update");
    const updated = await db.transaction(async (tx) => {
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
      return withLabels(tx, row);
    });
    publish(boardId, { type: "card.updated", cardId, patch: parsed });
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
      await requireRole(userId(request), boardId, "delete");
      const [existing] = await db
        .select({ id: cards.id })
        .from(cards)
        .innerJoin(columns, eq(cards.columnId, columns.id))
        .where(and(eq(cards.id, cardId), eq(columns.boardId, boardId)))
        .limit(1);
      if (!existing) throw notFound("Card not found");
      await db.delete(cards).where(eq(cards.id, cardId));
      publish(boardId, { type: "card.deleted", cardId });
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
      await requireRole(userId(request), boardId, "update");
      const updated = await moveCard(boardId, cardId, parsed);
      publish(boardId, {
        type: "card.moved",
        cardId,
        columnId: updated.columnId,
        order: updated.order,
        version: updated.version,
      });
      return updated;
    },
  );
}
