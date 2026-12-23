import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  createColumnSchema,
  moveColumnSchema,
  updateColumnSchema,
} from "@flowboard/shared";
import { db } from "../db/index.js";
import { boards, columns } from "../db/schema.js";
import { conflict, notFound } from "../errors.js";
import {
  authenticate,
  parseBody,
  requireRole,
  userId,
} from "../http/helpers.js";
import { moveColumn, nextColumnOrder } from "../services/cards.js";
import { publish } from "../services/realtime.js";

export function registerColumnRoutes(app: FastifyInstance) {
  app.post("/boards/:boardId/columns", authenticate, async (request, reply) => {
    const { boardId } = request.params as { boardId: string };
    const parsed = parseBody(
      createColumnSchema,
      request.body,
      "Invalid column",
    );
    await requireRole(userId(request), boardId, "create");
    const column = await db.transaction(async (tx) => {
      await tx
        .select({ id: boards.id })
        .from(boards)
        .where(eq(boards.id, boardId))
        .limit(1)
        .for("update");
      const [created] = await tx
        .insert(columns)
        .values({
          boardId,
          name: parsed.name,
          order: await nextColumnOrder(tx, boardId),
        })
        .returning();
      if (!created) throw new Error("Could not create column");
      return created;
    });
    publish(boardId, { type: "column.created", column });
    return reply.code(201).send(column);
  });

  app.patch(
    "/boards/:boardId/columns/:columnId",
    authenticate,
    async (request) => {
      const { boardId, columnId } = request.params as {
        boardId: string;
        columnId: string;
      };
      const parsed = parseBody(
        updateColumnSchema,
        request.body,
        "Invalid column update",
      );
      await requireRole(userId(request), boardId, "update");
      const { version, ...patch } = parsed;
      const [updated] = await db
        .update(columns)
        .set({ ...patch, version: sql`${columns.version} + 1` })
        .where(
          and(
            eq(columns.id, columnId),
            eq(columns.boardId, boardId),
            ...(version !== undefined ? [eq(columns.version, version)] : []),
          ),
        )
        .returning();
      if (!updated) {
        const [existing] = await db
          .select({ id: columns.id })
          .from(columns)
          .where(and(eq(columns.id, columnId), eq(columns.boardId, boardId)))
          .limit(1);
        if (existing)
          throw conflict("Column changed elsewhere. Board refreshed.");
        throw notFound("Column not found");
      }
      publish(boardId, { type: "column.updated", column: updated });
      return updated;
    },
  );

  app.patch(
    "/boards/:boardId/columns/:columnId/move",
    authenticate,
    async (request) => {
      const { boardId, columnId } = request.params as {
        boardId: string;
        columnId: string;
      };
      const parsed = parseBody(
        moveColumnSchema,
        request.body,
        "Invalid position",
      );
      await requireRole(userId(request), boardId, "update");
      const updated = await moveColumn(boardId, columnId, parsed);
      publish(boardId, {
        type: "column.moved",
        columnId,
        order: updated.order,
        version: updated.version,
      });
      return updated;
    },
  );

  app.delete(
    "/boards/:boardId/columns/:columnId",
    authenticate,
    async (request, reply) => {
      const { boardId, columnId } = request.params as {
        boardId: string;
        columnId: string;
      };
      await requireRole(userId(request), boardId, "delete");
      const [removed] = await db
        .delete(columns)
        .where(and(eq(columns.id, columnId), eq(columns.boardId, boardId)))
        .returning({ id: columns.id });
      if (!removed) throw notFound("Column not found");
      publish(boardId, { type: "column.deleted", columnId });
      return reply.code(204).send();
    },
  );
}
