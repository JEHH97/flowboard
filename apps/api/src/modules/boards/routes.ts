import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import {
  activityQuerySchema,
  createBoardLabelSchema,
  createBoardSchema,
  updateBoardSchema,
} from "@flowboard/shared";
import { db } from "../../platform/db/index.js";
import type { ApiConfig } from "../../platform/config.js";
import {
  boardEventLog,
  boardLabels,
  boards,
  cardAttachments,
  cardLabels,
  cards,
  columns,
  memberships,
} from "../../platform/db/schema.js";
import { notFound } from "../../platform/errors.js";
import {
  authenticate,
  parseBody,
  requireRole,
  userId,
} from "../../platform/http/helpers.js";
import { createBoardForUser, loadBoard } from "./service.js";
import { DEMO_EMAIL, isCanonicalDemoId } from "../../platform/demo-account.js";
import { users } from "../../platform/db/schema.js";
import { ApiError } from "../../platform/errors.js";
import {
  listActivity,
  publishMutationWithActivity,
  recordActivity,
} from "../activity/service.js";
import {
  allocateBoardSeq,
  sequencedEvent,
  type RealtimeHub,
} from "../../platform/realtime/hub.js";

export function registerBoardRoutes(
  app: FastifyInstance,
  config: ApiConfig,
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
          {
            sub: user,
            boardId,
            kind: "socket",
            jti: randomUUID(),
            // Bind the socket to the auth session so heartbeat
            // revalidation can kill it when the session is revoked
            // (logout, password change, refresh reuse).
            sid: (request.user as { sid?: string }).sid,
          },
          { expiresIn: "60s", algorithm: "HS256" },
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
      "Invalid board details",
    );
    const board = await createBoardForUser(userId(request), parsed);
    return reply.code(201).send(board);
  });

  app.get("/boards/:boardId", authenticate, async (request) => {
    const { boardId } = request.params as { boardId: string };
    const role = await requireRole(userId(request), boardId, "read");
    const board = await loadBoard(boardId, role);
    if (!board) throw notFound("Board not found");
    return board;
  });

  app.get("/boards/:boardId/cards", authenticate, async (request) => {
    const { boardId } = request.params as { boardId: string };
    await requireRole(userId(request), boardId, "read");
    const query = parseBody(
      z.object({
        columnId: z.string().uuid(),
        afterOrder: z.coerce.number().optional(),
        limit: z.coerce.number().int().min(1).max(500).default(200),
      }),
      request.query,
      "Invalid card page",
    );
    const page = await db
      .select({ card: cards })
      .from(cards)
      .innerJoin(columns, eq(cards.columnId, columns.id))
      .where(
        and(
          eq(columns.boardId, boardId),
          eq(cards.columnId, query.columnId),
          isNull(cards.archivedAt),
          ...(query.afterOrder !== undefined
            ? [gt(cards.order, query.afterOrder)]
            : []),
        ),
      )
      .orderBy(asc(cards.order), asc(cards.id))
      .limit(query.limit);
    const labelRows = page.length
      ? await db
          .select({ cardId: cardLabels.cardId, labelName: boardLabels.name })
          .from(cardLabels)
          .innerJoin(boardLabels, eq(boardLabels.id, cardLabels.labelId))
          .where(
            sql`${cardLabels.cardId} in (${sql.join(
              page.map((r) => sql`${r.card.id}::uuid`),
              sql`, `,
            )})`,
          )
          .orderBy(asc(boardLabels.name))
      : [];
    const byId = new Map<string, Record<string, unknown>>(
      page.map((r) => [r.card.id, { ...r.card, labels: [] as string[] }]),
    );
    for (const row of labelRows)
      (byId.get(row.cardId)?.labels as string[] | undefined)?.push(
        row.labelName,
      );
    const items = [...byId.values()];
    return {
      items,
      nextAfterOrder:
        items.length === query.limit ? (items.at(-1)?.order as number) : null,
    };
  });

  app.get("/boards/:boardId/events", authenticate, async (request) => {
    const { boardId } = request.params as { boardId: string };
    await requireRole(userId(request), boardId, "read");
    const query = parseBody(
      z.object({
        afterSeq: z.coerce.number().int().min(0).default(0),
        limit: z.coerce.number().int().min(1).max(1000).default(500),
      }),
      request.query,
      "Invalid event replay query",
    );
    const rows = await db
      .select()
      .from(boardEventLog)
      .where(
        and(
          eq(boardEventLog.boardId, boardId),
          gt(boardEventLog.seq, query.afterSeq),
        ),
      )
      .orderBy(asc(boardEventLog.seq))
      .limit(query.limit + 1);
    const [board] = await db
      .select({ realtimeSeq: boards.realtimeSeq })
      .from(boards)
      .where(eq(boards.id, boardId))
      .limit(1);
    const page = rows.slice(0, query.limit);
    const realtimeSeq = board?.realtimeSeq ?? 0;
    // hasMore: another page exists after this one (the limit+1 row).
    // complete: replaying from afterSeq with this page alone reaches
    // the board's current seq over an unbroken chain — every row is
    // exactly the next seq, its payload agrees, nothing is left
    // over, and the chain reaches realtimeSeq. A pruned log, a
    // missing middle/tail event, or a truncated page is therefore
    // incomplete, and the client falls back to a snapshot. Clients
    // paging toward an older target seq validate the chain
    // themselves; complete is judged against realtimeSeq at read
    // time, so it can be false while a target replay still succeeds.
    const hasMore = rows.length > query.limit;
    const contiguous = page.every(
      (row, index) =>
        row.seq === query.afterSeq + 1 + index &&
        (row.event as { seq?: unknown }).seq === row.seq &&
        (row.event as { boardId?: unknown }).boardId === boardId,
    );
    const reachedSeq = page.at(-1)?.seq ?? query.afterSeq;
    const complete = contiguous && !hasMore && reachedSeq >= realtimeSeq;
    return {
      events: page.map((row) => row.event),
      complete,
      hasMore,
      realtimeSeq,
    };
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
      await tx
        .select({ id: boards.id })
        .from(boards)
        .where(eq(boards.id, boardId))
        .limit(1)
        .for("update");
      const [existing] = await tx
        .select({ id: boardLabels.id })
        .from(boardLabels)
        .where(
          and(
            eq(boardLabels.boardId, boardId),
            eq(boardLabels.name, parsed.name),
          ),
        )
        .limit(1);
      if (!existing) {
        const [countRow] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(boardLabels)
          .where(eq(boardLabels.boardId, boardId));
        if ((countRow?.count ?? 0) >= 100)
          throw new ApiError(
            400,
            "BAD_REQUEST",
            "This board already has 100 labels (the maximum). Delete one before adding more.",
          );
      }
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
    // Content is free inside a demo sandbox, including deleting its
    // clone of the canonical board. The canonical board itself is
    // protected: only the canonical account could own it, and it
    // must never be destroyed.
    const [account] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, actor))
      .limit(1);
    if (account?.email === DEMO_EMAIL) {
      const canonicalColumns = await db
        .select({ id: columns.id })
        .from(columns)
        .where(eq(columns.boardId, boardId));
      if (canonicalColumns.some((column) => isCanonicalDemoId(column.id)))
        throw new ApiError(
          403,
          "DEMO_READ_ONLY",
          "The canonical demo board cannot be deleted",
        );
    }
    const { seq, storageKeys } = await db.transaction(async (tx) => {
      // Allocate before the row disappears so the deletion event still
      // carries the next sequence for connected clients.
      const seq = await allocateBoardSeq(tx, boardId);
      if (seq === null) throw notFound("Board not found");
      // Attachment rows cascade away with the board; capture their
      // storage keys first so the files do not orphan in the volume.
      const attachments = await tx
        .select({ storageKey: cardAttachments.storageKey })
        .from(cardAttachments)
        .where(eq(cardAttachments.boardId, boardId));
      const [board] = await tx
        .delete(boards)
        .where(eq(boards.id, boardId))
        .returning({ id: boards.id });
      if (!board) throw notFound("Board not found");
      return { seq, storageKeys: attachments.map((row) => row.storageKey) };
    });
    // Best-effort file cleanup after commit: the board is gone either
    // way, a leftover file must not fail the request.
    const root = resolve(config.uploadDir);
    for (const storageKey of storageKeys) {
      const target = resolve(join(root, storageKey));
      if (target.startsWith(root + sep))
        await rm(target, { force: true }).catch((error: unknown) =>
          request.log.warn({ err: error }, "Attachment cleanup failed"),
        );
    }
    const boardDir = resolve(join(root, boardId));
    if (boardDir.startsWith(root + sep))
      await rm(boardDir, { recursive: true, force: true }).catch(
        (error: unknown) =>
          request.log.warn({ err: error }, "Attachment cleanup failed"),
      );
    await realtime.publish(
      sequencedEvent(boardId, seq, actor, { type: "board.deleted" }),
    );
    return reply.code(204).send();
  });
}
