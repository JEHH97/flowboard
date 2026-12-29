import type { FastifyInstance } from "fastify";
import {
  authenticate,
  requireRole,
  userId,
} from "../../platform/http/helpers.js";
import { publishMutationWithActivity } from "../activity/service.js";
import {
  archiveCard,
  archiveColumn,
  listArchived,
  restoreCard,
  restoreColumn,
} from "./service.js";
import type { RealtimeHub } from "../../platform/realtime/hub.js";

/**
 * Archive / trash (Phase 3d). Listing archived items needs `read`
 * (every role, viewers included); archiving and restoring need
 * `update` and permanent deletion needs `delete`, so both stay with
 * editors and owners. Permanent deletion itself lives on the
 * existing DELETE card/column routes, which now reject active items.
 */
export function registerArchiveRoutes(
  app: FastifyInstance,
  realtime: RealtimeHub,
) {
  app.get("/boards/:boardId/archived", authenticate, async (request) => {
    const { boardId } = request.params as { boardId: string };
    await requireRole(userId(request), boardId, "read");
    return listArchived(boardId);
  });

  app.post(
    "/boards/:boardId/cards/:cardId/archive",
    authenticate,
    async (request) => {
      const { boardId, cardId } = request.params as {
        boardId: string;
        cardId: string;
      };
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const result = await archiveCard(boardId, cardId, actor);
      await publishMutationWithActivity(
        realtime,
        boardId,
        result.seq,
        actor,
        {
          type: "card.archived",
          cardId: result.cardId,
          columnId: result.columnId,
        },
        result.activity,
      );
      return { id: result.cardId, columnId: result.columnId, archived: true };
    },
  );

  app.post(
    "/boards/:boardId/cards/:cardId/restore",
    authenticate,
    async (request) => {
      const { boardId, cardId } = request.params as {
        boardId: string;
        cardId: string;
      };
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const result = await restoreCard(boardId, cardId, actor);
      await publishMutationWithActivity(
        realtime,
        boardId,
        result.seq,
        actor,
        {
          type: "card.restored",
          card: result.card,
          ordering: result.ordering,
        },
        result.activity,
      );
      return result.card;
    },
  );

  app.post(
    "/boards/:boardId/columns/:columnId/archive",
    authenticate,
    async (request) => {
      const { boardId, columnId } = request.params as {
        boardId: string;
        columnId: string;
      };
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const result = await archiveColumn(boardId, columnId, actor);
      await publishMutationWithActivity(
        realtime,
        boardId,
        result.seq,
        actor,
        {
          type: "column.archived",
          columnId: result.columnId,
          cardIds: result.cardIds,
        },
        result.activity,
      );
      return { id: result.columnId, archived: true, cardIds: result.cardIds };
    },
  );

  app.post(
    "/boards/:boardId/columns/:columnId/restore",
    authenticate,
    async (request) => {
      const { boardId, columnId } = request.params as {
        boardId: string;
        columnId: string;
      };
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const result = await restoreColumn(boardId, columnId, actor);
      await publishMutationWithActivity(
        realtime,
        boardId,
        result.seq,
        actor,
        {
          type: "column.restored",
          column: result.column,
          cards: result.cards,
          ordering: result.ordering,
        },
        result.activity,
      );
      return { ...result.column, cards: result.cards };
    },
  );
}
