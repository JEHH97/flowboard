import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  createChecklistItemSchema,
  moveChecklistItemSchema,
  updateChecklistItemSchema,
} from "@flowboard/shared";
import {
  authenticate,
  parseBody,
  requireRole,
  userId,
} from "../../platform/http/helpers.js";
import { publishFinalizedMutations } from "../activity/service.js";
import {
  createChecklistItem,
  deleteChecklistItem,
  getChecklist,
  moveChecklistItem,
  updateChecklistItem,
  type ChecklistMutationResult,
} from "./service.js";
import type { RealtimeHub } from "../../platform/realtime/hub.js";

interface ChecklistParams {
  boardId: string;
  cardId: string;
  itemId?: string;
}

/**
 * Card checklist (Phase 3c): one list per card. Reading needs board
 * membership; writing needs the `update` action, so viewers read the
 * checklist (and can still comment) without gaining item edits.
 * Every mutation answers with the full list + progress and publishes
 * one sequenced checklist.updated event carrying the same payload.
 */
export function registerChecklistRoutes(
  app: FastifyInstance,
  realtime: RealtimeHub,
) {
  async function publish(
    boardId: string,
    actor: string,
    result: ChecklistMutationResult,
  ) {
    // Checklist event, its activity, then any automation effects —
    // one gapless sequence block, published in execution order.
    await publishFinalizedMutations(realtime, boardId, actor, result.events);
  }

  app.get(
    "/boards/:boardId/cards/:cardId/checklist",
    authenticate,
    async (request) => {
      const { boardId, cardId } = request.params as ChecklistParams;
      await requireRole(userId(request), boardId, "read");
      return getChecklist(boardId, cardId);
    },
  );

  app.post(
    "/boards/:boardId/cards/:cardId/checklist",
    authenticate,
    async (request, reply) => {
      const { boardId, cardId } = request.params as ChecklistParams;
      const parsed = parseBody(
        createChecklistItemSchema,
        request.body,
        "Invalid checklist item",
      );
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const result = await createChecklistItem(boardId, cardId, actor, parsed);
      await publish(boardId, actor, result);
      return reply.code(201).send({
        ...result.state,
        item: result.item,
        seq: result.seq,
        automations: result.automations,
      });
    },
  );

  app.post(
    "/boards/:boardId/cards/:cardId/checklist/bulk",
    authenticate,
    async (request, reply) => {
      const { boardId, cardId } = request.params as ChecklistParams;
      const parsed = parseBody(
        z.object({
          items: z.array(z.string().trim().min(1).max(200)).min(1).max(100),
        }),
        request.body,
        "Invalid checklist items",
      );
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      let result: ChecklistMutationResult | null = null;
      for (const title of parsed.items) {
        result = await createChecklistItem(boardId, cardId, actor, { title });
        await publish(boardId, actor, result);
      }
      return reply.code(201).send({
        ...result?.state,
        item: result?.item,
        seq: result?.seq,
        automations: result?.automations,
      });
    },
  );

  app.patch(
    "/boards/:boardId/cards/:cardId/checklist/:itemId",
    authenticate,
    async (request) => {
      const { boardId, cardId, itemId } =
        request.params as Required<ChecklistParams>;
      const parsed = parseBody(
        updateChecklistItemSchema,
        request.body,
        "Invalid checklist item update",
      );
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const result = await updateChecklistItem(
        boardId,
        cardId,
        itemId,
        actor,
        parsed,
      );
      await publish(boardId, actor, result);
      return {
        ...result.state,
        item: result.item,
        seq: result.seq,
        automations: result.automations,
      };
    },
  );

  app.patch(
    "/boards/:boardId/cards/:cardId/checklist/:itemId/move",
    authenticate,
    async (request) => {
      const { boardId, cardId, itemId } =
        request.params as Required<ChecklistParams>;
      const parsed = parseBody(
        moveChecklistItemSchema,
        request.body,
        "Invalid checklist position",
      );
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const result = await moveChecklistItem(
        boardId,
        cardId,
        itemId,
        actor,
        parsed,
      );
      await publish(boardId, actor, result);
      return {
        ...result.state,
        item: result.item,
        seq: result.seq,
        automations: result.automations,
      };
    },
  );

  app.delete(
    "/boards/:boardId/cards/:cardId/checklist/:itemId",
    authenticate,
    async (request) => {
      const { boardId, cardId, itemId } =
        request.params as Required<ChecklistParams>;
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const result = await deleteChecklistItem(boardId, cardId, itemId, actor);
      await publish(boardId, actor, result);
      return {
        ...result.state,
        item: null,
        seq: result.seq,
        automations: result.automations,
      };
    },
  );
}
