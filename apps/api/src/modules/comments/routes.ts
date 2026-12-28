import type { FastifyInstance } from "fastify";
import { createCommentSchema, updateCommentSchema } from "@flowboard/shared";
import {
  authenticate,
  parseBody,
  requireRole,
  userId,
} from "../../platform/http/helpers.js";
import { publishMutationWithActivity } from "../activity/service.js";
import {
  createComment,
  deleteComment,
  listComments,
  updateComment,
} from "./service.js";
import type { RealtimeHub } from "../../platform/realtime/hub.js";
import { publishNotifications } from "../notifications/service.js";

interface CommentParams {
  boardId: string;
  cardId: string;
  commentId?: string;
}

/**
 * Card comments (Phase 3b). Reading needs board membership; writing
 * needs the `comment` action, which every role has — viewers join the
 * conversation without gaining card edits. Author/owner rules for
 * edit/delete live in the service, inside the mutation transaction.
 */
export function registerCommentRoutes(
  app: FastifyInstance,
  realtime: RealtimeHub,
) {
  app.get(
    "/boards/:boardId/cards/:cardId/comments",
    authenticate,
    async (request) => {
      const { boardId, cardId } = request.params as CommentParams;
      await requireRole(userId(request), boardId, "read");
      const query = request.query as { limit?: string; cursor?: string };
      const limit = query.limit ? Number(query.limit) : undefined;
      return listComments(boardId, cardId, {
        limit:
          limit !== undefined && Number.isFinite(limit) ? limit : undefined,
        cursor: query.cursor,
      });
    },
  );

  app.post(
    "/boards/:boardId/cards/:cardId/comments",
    authenticate,
    async (request, reply) => {
      const { boardId, cardId } = request.params as CommentParams;
      const parsed = parseBody(
        createCommentSchema,
        request.body,
        "Invalid comment",
      );
      const actor = userId(request);
      await requireRole(actor, boardId, "comment");
      const { comment, commentCount, seq, activity, notifications } =
        await createComment(boardId, cardId, actor, parsed);
      await publishMutationWithActivity(
        realtime,
        boardId,
        seq,
        actor,
        {
          type: "comment.created",
          comment,
          commentCount,
        },
        activity,
      );
      await publishNotifications(realtime, notifications);
      return reply.code(201).send(comment);
    },
  );

  app.patch(
    "/boards/:boardId/cards/:cardId/comments/:commentId",
    authenticate,
    async (request) => {
      const { boardId, cardId, commentId } =
        request.params as Required<CommentParams>;
      const parsed = parseBody(
        updateCommentSchema,
        request.body,
        "Invalid comment",
      );
      const actor = userId(request);
      await requireRole(actor, boardId, "comment");
      const { comment, commentCount, seq, activity, notifications } =
        await updateComment(boardId, cardId, commentId, actor, parsed);
      // A no-op edit publishes nothing and records nothing.
      if (seq !== null)
        await publishMutationWithActivity(
          realtime,
          boardId,
          seq,
          actor,
          {
            type: "comment.updated",
            comment,
            commentCount,
          },
          activity,
        );
      await publishNotifications(realtime, notifications);
      return comment;
    },
  );

  app.delete(
    "/boards/:boardId/cards/:cardId/comments/:commentId",
    authenticate,
    async (request) => {
      const { boardId, cardId, commentId } =
        request.params as Required<CommentParams>;
      const actor = userId(request);
      await requireRole(actor, boardId, "comment");
      const result = await deleteComment(boardId, cardId, commentId, actor);
      await publishMutationWithActivity(
        realtime,
        boardId,
        result.seq,
        actor,
        {
          type: "comment.deleted",
          commentId: result.commentId,
          cardId: result.cardId,
          commentCount: result.commentCount,
        },
        result.activity,
      );
      return {
        id: result.commentId,
        cardId: result.cardId,
        commentCount: result.commentCount,
      };
    },
  );
}
