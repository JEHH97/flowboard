import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  createColumnSchema,
  moveColumnSchema,
  updateColumnSchema,
} from "@flowboard/shared";
import { db } from "../../platform/db/index.js";
import type { ApiConfig } from "../../platform/config.js";
import { removeStoredAttachmentFiles } from "../../platform/attachments.js";
import { badRequest } from "../../platform/errors.js";
import { boards, columns } from "../../platform/db/schema.js";
import {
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
import { moveColumn, nextColumnOrder } from "../cards/service.js";
import {
  publishMutationWithActivity,
  recordActivity,
} from "../activity/service.js";
import { deleteColumnPermanently } from "../archive/service.js";
import {
  allocateBoardSeq,
  type RealtimeHub,
} from "../../platform/realtime/hub.js";

export function registerColumnRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  realtime: RealtimeHub,
) {
  app.post("/boards/:boardId/columns", authenticate, async (request, reply) => {
    const { boardId } = request.params as { boardId: string };
    const parsed = parseBody(
      createColumnSchema,
      request.body,
      "Invalid column",
    );
    const actor = userId(request);
    await requireRole(actor, boardId, "create");
    const { column, seq, activity } = await db.transaction(async (tx) => {
      await tx
        .select({ id: boards.id })
        .from(boards)
        .where(eq(boards.id, boardId))
        .limit(1)
        .for("update");
      const [countRow] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(columns)
        .where(eq(columns.boardId, boardId));
      if ((countRow?.count ?? 0) >= 100)
        throw badRequest(
          "This board already has 100 columns (the maximum). Delete one before adding more.",
        );
      const [created] = await tx
        .insert(columns)
        .values({
          boardId,
          name: parsed.name,
          wipLimit: parsed.wipLimit ?? null,
          order: await nextColumnOrder(tx, boardId),
        })
        .returning();
      if (!created) throw new Error("Could not create column");
      const seq = await allocateBoardSeq(tx, boardId, 2);
      if (seq === null) throw notFound("Board not found");
      const activity = await recordActivity(tx, {
        boardId,
        actorId: actor,
        entityType: "column",
        entityId: created.id,
        action: "column.created",
        metadata: { name: created.name },
        seq: seq + 1,
      });
      return { column: created, seq, activity };
    });
    await publishMutationWithActivity(
      realtime,
      boardId,
      seq,
      actor,
      { type: "column.created", column },
      activity,
    );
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
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const { version, ...patch } = parsed;
      const { updated, seq, activity } = await db.transaction(async (tx) => {
        const [previous] = await tx
          .select({ name: columns.name, archivedAt: columns.archivedAt })
          .from(columns)
          .where(and(eq(columns.id, columnId), eq(columns.boardId, boardId)))
          .limit(1);
        if (previous?.archivedAt) throw archivedColumnConflict();
        const [updated] = await tx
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
          const [existing] = await tx
            .select({ id: columns.id })
            .from(columns)
            .where(and(eq(columns.id, columnId), eq(columns.boardId, boardId)))
            .limit(1);
          if (existing)
            throw conflict("Column changed elsewhere. Board refreshed.");
          throw notFound("Column not found");
        }
        const seq = await allocateBoardSeq(tx, boardId, 2);
        if (seq === null) throw notFound("Board not found");
        const activity = await recordActivity(tx, {
          boardId,
          actorId: actor,
          entityType: "column",
          entityId: updated.id,
          action: "column.updated",
          metadata: {
            name: updated.name,
            wipLimit: updated.wipLimit,
            previousName: previous?.name ?? null,
          },
          seq: seq + 1,
        });
        return { updated, seq, activity };
      });
      await publishMutationWithActivity(
        realtime,
        boardId,
        seq,
        actor,
        { type: "column.updated", column: updated },
        activity,
      );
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
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const { column, ordering, seq, activity } = await moveColumn(
        boardId,
        columnId,
        parsed,
        actor,
      );
      await publishMutationWithActivity(
        realtime,
        boardId,
        seq,
        actor,
        { type: "column.moved", column, ordering },
        activity,
      );
      return column;
    },
  );

  // Permanent deletion only, like cards: active columns answer 409
  // (archive first); archived columns go for good with their cards.
  app.delete(
    "/boards/:boardId/columns/:columnId",
    authenticate,
    async (request, reply) => {
      const { boardId, columnId } = request.params as {
        boardId: string;
        columnId: string;
      };
      const actor = userId(request);
      await requireRole(actor, boardId, "delete");
      const { seq, activity, storageKeys } = await deleteColumnPermanently(
        boardId,
        columnId,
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
        { type: "column.deleted", columnId },
        activity,
      );
      return reply.code(204).send();
    },
  );
}
