import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  activityQuerySchema,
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
import {
  listActivity,
  publishMutationWithActivity,
  recordActivity,
} from "../services/activity.js";
import {
  allocateBoardSeq,
  sequencedEvent,
  type RealtimeHub,
} from "../services/realtime.js";

export function registerBoardRoutes(
  app: FastifyInstance,
  realtime: RealtimeHub,
) {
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

  app.get("/boards/:boardId/activity", authenticate, async (request) => {
    const { boardId } = request.params as { boardId: string };
    await requireRole(userId(request), boardId, "read");
    const parsed = parseBody(
      activityQuerySchema,
      request.query,
      "Invalid activity query",
    );
    return listActivity({ boardId, ...parsed });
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
    const actor = userId(request);
    await requireRole(actor, boardId, "create");
    const { label, seq, activity } = await db.transaction(async (tx) => {
      // Insert-or-recolour, distinguishing a genuinely new label (which
      // is recorded) from recolouring an existing one (which is not a
      // creation and must not fabricate a second label.created entry).
      const [inserted] = await tx
        .insert(boardLabels)
        .values({ boardId, ...parsed })
        .onConflictDoNothing({
          target: [boardLabels.boardId, boardLabels.name],
        })
        .returning();
      const [label] = inserted
        ? [inserted]
        : await tx
            .update(boardLabels)
            .set({ color: parsed.color })
            .where(
              and(
                eq(boardLabels.boardId, boardId),
                eq(boardLabels.name, parsed.name),
              ),
            )
            .returning();
      if (!label) throw new Error("Could not save label");
      const seq = await allocateBoardSeq(tx, boardId, inserted ? 2 : 1);
      if (seq === null) throw notFound("Board not found");
      const activity = inserted
        ? await recordActivity(tx, {
            boardId,
            actorId: actor,
            entityType: "label",
            entityId: label.id,
            action: "label.created",
            metadata: { name: label.name, color: label.color },
            seq: seq + 1,
          })
        : null;
      return { label, seq, activity };
    });
    await publishMutationWithActivity(
      realtime,
      boardId,
      seq,
      actor,
      { type: "label.created", label },
      activity,
    );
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
      const actor = userId(request);
      await requireRole(actor, boardId, "delete-board");
      const { deleted, seq, activity } = await db.transaction(async (tx) => {
        const [deleted] = await tx
          .delete(boardLabels)
          .where(
            and(eq(boardLabels.id, labelId), eq(boardLabels.boardId, boardId)),
          )
          .returning({
            id: boardLabels.id,
            name: boardLabels.name,
            color: boardLabels.color,
          });
        if (!deleted) throw notFound("Label not found");
        const seq = await allocateBoardSeq(tx, boardId, 2);
        if (seq === null) throw notFound("Board not found");
        const activity = await recordActivity(tx, {
          boardId,
          actorId: actor,
          entityType: "label",
          entityId: deleted.id,
          action: "label.deleted",
          metadata: { name: deleted.name, color: deleted.color },
          seq: seq + 1,
        });
        return { deleted, seq, activity };
      });
      await publishMutationWithActivity(
        realtime,
        boardId,
        seq,
        actor,
        { type: "label.deleted", labelId, name: deleted.name },
        activity,
      );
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
    const actor = userId(request);
    await requireRole(actor, boardId, "update");
    const { board, seq, activity } = await db.transaction(async (tx) => {
      const [previous] = await tx
        .select({ name: boards.name })
        .from(boards)
        .where(eq(boards.id, boardId))
        .limit(1)
        .for("update");
      if (!previous) throw notFound("Board not found");
      const [board] = await tx
        .update(boards)
        .set(parsed)
        .where(eq(boards.id, boardId))
        .returning();
      if (!board) throw notFound("Board not found");
      const seq = await allocateBoardSeq(tx, boardId, 2);
      if (seq === null) throw notFound("Board not found");
      const activity = await recordActivity(tx, {
        boardId,
        actorId: actor,
        entityType: "board",
        entityId: board.id,
        action: "board.updated",
        metadata: { name: board.name, previousName: previous.name },
        seq: seq + 1,
      });
      return { board, seq, activity };
    });
    await publishMutationWithActivity(
      realtime,
      boardId,
      seq,
      actor,
      { type: "board.updated", board: { id: board.id, name: board.name } },
      activity,
    );
    return board;
  });

  app.delete("/boards/:boardId", authenticate, async (request, reply) => {
    const { boardId } = request.params as { boardId: string };
    const actor = userId(request);
    await requireRole(actor, boardId, "delete-board");
    const seq = await db.transaction(async (tx) => {
      // Allocate before the row disappears so the deletion event still
      // carries the next sequence for connected clients.
      const seq = await allocateBoardSeq(tx, boardId);
      if (seq === null) throw notFound("Board not found");
      const [board] = await tx
        .delete(boards)
        .where(eq(boards.id, boardId))
        .returning({ id: boards.id });
      if (!board) throw notFound("Board not found");
      return seq;
    });
    await realtime.publish(
      sequencedEvent(boardId, seq, actor, { type: "board.deleted" }),
    );
    return reply.code(204).send();
  });
}
