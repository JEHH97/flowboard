import type { FastifyInstance } from "fastify";
import {
  automationInputSchema,
  automationPatchSchema,
} from "@flowboard/shared";
import {
  authenticate,
  parseBody,
  requireRole,
  userId,
} from "../http/helpers.js";
import { publishFinalizedMutations } from "../services/activity.js";
import {
  createAutomation,
  deleteAutomation,
  listAutomations,
  updateAutomation,
} from "../services/automations.js";
import type { RealtimeHub } from "../services/realtime.js";

interface AutomationParams {
  boardId: string;
  automationId?: string;
}

/**
 * Board automations (Phase 3f): rules are board configuration, so
 * reading needs membership (viewers see exactly what will happen to
 * cards) and writing needs the `update` action (owner/editor).
 * Outsiders get the same 403 as every other board route.
 */
export function registerAutomationRoutes(
  app: FastifyInstance,
  realtime: RealtimeHub,
) {
  app.get("/boards/:boardId/automations", authenticate, async (request) => {
    const { boardId } = request.params as AutomationParams;
    const actor = userId(request);
    await requireRole(actor, boardId, "read");
    const { automations, events } = await listAutomations(boardId, actor);
    // Listing can switch off rules whose references died; announce
    // that like any other mutation so open panels stay exact.
    await publishFinalizedMutations(realtime, boardId, actor, events);
    return automations;
  });

  app.post(
    "/boards/:boardId/automations",
    authenticate,
    async (request, reply) => {
      const { boardId } = request.params as AutomationParams;
      const parsed = parseBody(
        automationInputSchema,
        request.body,
        "Invalid automation rule",
      );
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const { automation, events } = await createAutomation(
        boardId,
        actor,
        parsed,
      );
      await publishFinalizedMutations(realtime, boardId, actor, events);
      return reply.code(201).send(automation);
    },
  );

  app.patch(
    "/boards/:boardId/automations/:automationId",
    authenticate,
    async (request) => {
      const { boardId, automationId } =
        request.params as Required<AutomationParams>;
      const parsed = parseBody(
        automationPatchSchema,
        request.body,
        "Invalid automation rule update",
      );
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const { automation, events } = await updateAutomation(
        boardId,
        automationId,
        actor,
        parsed,
      );
      await publishFinalizedMutations(realtime, boardId, actor, events);
      return automation;
    },
  );

  app.delete(
    "/boards/:boardId/automations/:automationId",
    authenticate,
    async (request, reply) => {
      const { boardId, automationId } =
        request.params as Required<AutomationParams>;
      const actor = userId(request);
      await requireRole(actor, boardId, "update");
      const { events } = await deleteAutomation(boardId, automationId, actor);
      await publishFinalizedMutations(realtime, boardId, actor, events);
      return reply.code(204).send();
    },
  );
}
