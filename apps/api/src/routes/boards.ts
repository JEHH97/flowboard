import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  createBoardLabelSchema,
  createBoardSchema,
  updateBoardSchema,
} from "@flowboard/shared";
import { db } from "../db/index.js";
import { boardLabels, boards, memberships, users } from "../db/schema.js";
import { notFound } from "../errors.js";
import {
  authenticate,
  parseBody,
  requireRole,
  userId,
} from "../http/helpers.js";
import { createBoardForUser, loadBoard } from "../services/boards.js";
import { publish } from "../services/realtime.js";

export function registerBoardRoutes(app: FastifyInstance) {
  app.post(
    "/boards/:boardId/live-ticket",
    authenticate,
    async (request, reply) => {
      const { boardId } = request.params as { boardId: string };
      const user = userId(request);
      await requireRole(user, boardId, "read");
      reply.header("cache-control", "no-store");
      return {
        ticket: app.jwt.sign(
          { sub: user, boardId, kind: "socket", jti: randomUUID() },
          { expiresIn: "60s" },
        ),
        expiresIn: 60,
      };
    },
  );

  app.get("/boards", authenticate, async (request) => {
    const user = userId(request);
    return db
      .select({ id: boards.id, name: boards.name, role: memberships.role })
      .from(boards)
      .innerJoin(memberships, eq(boards.id, memberships.boardId))
      .where(eq(memberships.userId, user))
      .orderBy(
        sql`case ${memberships.role} when 'owner' then 0 when 'editor' then 1 else 2 end`,
        asc(boards.createdAt),
        asc(boards.id),
      );
  });

  app.post("/boards", authenticate, async (request, reply) => {
    const parsed = parseBody(
      createBoardSchema,
      request.body,
      "Invalid board name",
    );
    const board = await createBoardForUser(userId(request), parsed.name);
    return reply.code(201).send(board);
  });

  app.get("/boards/:boardId", authenticate, async (request) => {
    const { boardId } = request.params as { boardId: string };
    const role = await requireRole(userId(request), boardId, "read");
    const board = await loadBoard(boardId, role);
    if (!board) throw notFound("Board not found");
    return board;
  });

  app.get("/boards/:boardId/members", authenticate, async (request) => {
    const { boardId } = request.params as { boardId: string };
    await requireRole(userId(request), boardId, "read");
    return db
      .select({
        id: users.id,
        email: users.email,
        displayName: users.displayName,
        role: memberships.role,
      })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.boardId, boardId));
  });

  app.get("/boards/:boardId/labels", authenticate, async (request) => {
    const { boardId } = request.params as { boardId: string };
    await requireRole(userId(request), boardId, "read");
    return db
      .select()
      .from(boardLabels)
      .where(eq(boardLabels.boardId, boardId))
      .orderBy(asc(boardLabels.name));
  });

  app.post("/boards/:boardId/labels", authenticate, async (request, reply) => {
    const { boardId } = request.params as { boardId: string };
    const parsed = parseBody(
      createBoardLabelSchema,
      request.body,
      "Invalid label",
    );
    await requireRole(userId(request), boardId, "create");
    const [label] = await db
      .insert(boardLabels)
      .values({ boardId, ...parsed })
      .onConflictDoUpdate({
        target: [boardLabels.boardId, boardLabels.name],
        set: { color: parsed.color },
      })
      .returning();
    if (!label) throw new Error("Could not save label");
    publish(boardId, { type: "label.created", label });
    return reply.code(201).send(label);
  });

  app.delete(
    "/boards/:boardId/labels/:labelId",
    authenticate,
    async (request, reply) => {
      const { boardId, labelId } = request.params as {
        boardId: string;
        labelId: string;
      };
      await requireRole(userId(request), boardId, "delete-board");
      const [deleted] = await db
        .delete(boardLabels)
        .where(
          and(eq(boardLabels.id, labelId), eq(boardLabels.boardId, boardId)),
        )
        .returning({ id: boardLabels.id });
      if (!deleted) throw notFound("Label not found");
      publish(boardId, { type: "label.deleted", labelId });
      return reply.code(204).send();
    },
  );

  app.patch("/boards/:boardId", authenticate, async (request) => {
    const { boardId } = request.params as { boardId: string };
    const parsed = parseBody(
      updateBoardSchema,
      request.body,
      "Invalid board update",
    );
    await requireRole(userId(request), boardId, "update");
    const [board] = await db
      .update(boards)
      .set(parsed)
      .where(eq(boards.id, boardId))
      .returning();
    if (!board) throw notFound("Board not found");
    publish(boardId, { type: "board.updated", board });
    return board;
  });

  app.delete("/boards/:boardId", authenticate, async (request, reply) => {
    const { boardId } = request.params as { boardId: string };
    await requireRole(userId(request), boardId, "delete-board");
    const [board] = await db
      .delete(boards)
      .where(eq(boards.id, boardId))
      .returning({ id: boards.id });
    if (!board) throw notFound("Board not found");
    publish(boardId, { type: "board.deleted", boardId });
    return reply.code(204).send();
  });
}
