import type { FastifyInstance } from "fastify";
import { updateMemberRoleSchema } from "@flowboard/shared";
import {
  authenticate,
  parseBody,
  requireNotDemoAccount,
  requireRole,
  userId,
} from "../../platform/http/helpers.js";
import {
  changeMemberRole,
  leaveBoard,
  listMembersPanel,
  removeMember,
  revokeInvitation,
  type MemberMutationResult,
} from "./service.js";
import {
  sequencedEvent,
  type RealtimeHub,
} from "../../platform/realtime/hub.js";

/**
 * Member management routes. Reads are for every member (the panel is
 * read-only below owner); writes require the real "manage-members"
 * permission, re-checked inside the service transaction. Leaving is
 * the one write any non-owner member may perform on themselves.
 */
export function registerMemberRoutes(
  app: FastifyInstance,
  realtime: RealtimeHub,
) {
  /**
   * Publishes the sequenced events in order, evicting the removed /
   * departed member's sockets right after their member event lands
   * (they learn why, then receive nothing further — not even the
   * activity entry that follows).
   */
  async function publish(
    boardId: string,
    actorId: string,
    result: MemberMutationResult,
  ): Promise<void> {
    for (const [index, entry] of result.events.entries()) {
      await realtime.publish(
        sequencedEvent(boardId, entry.seq, actorId, entry.event),
      );
      // Evict between the member event and its activity entry: the
      // departed client exits on the event and never sees the rest.
      if (index === 0 && result.evictUserId)
        await realtime.evictMember(boardId, result.evictUserId);
      if (entry.activity)
        await realtime.publish(
          sequencedEvent(boardId, entry.seq + 1, actorId, {
            type: "activity.created",
            activity: entry.activity,
          }),
        );
    }
  }

  app.get("/boards/:boardId/members", authenticate, async (request) => {
    const { boardId } = request.params as { boardId: string };
    const actor = userId(request);
    await requireRole(actor, boardId, "read");
    const presence = await realtime.presenceSnapshot(boardId);
    return listMembersPanel(
      boardId,
      actor,
      new Set(presence.map((user) => user.userId)),
    );
  });

  app.patch(
    "/boards/:boardId/members/:userId",
    authenticate,
    async (request) => {
      const { boardId, userId: targetId } = request.params as {
        boardId: string;
        userId: string;
      };
      const parsed = parseBody(
        updateMemberRoleSchema,
        request.body,
        "Invalid member role",
      );
      const actor = userId(request);
      await requireNotDemoAccount(actor);
      await requireRole(
        actor,
        boardId,
        "manage-members",
        "Only board owners can manage members",
      );
      const result = await changeMemberRole({
        boardId,
        actorId: actor,
        userId: targetId,
        role: parsed.role,
      });
      await publish(boardId, actor, result);
      return result.member;
    },
  );

  app.delete(
    "/boards/:boardId/members/:userId",
    authenticate,
    async (request, reply) => {
      const { boardId, userId: targetId } = request.params as {
        boardId: string;
        userId: string;
      };
      const actor = userId(request);
      await requireNotDemoAccount(actor);
      await requireRole(
        actor,
        boardId,
        "manage-members",
        "Only board owners can manage members",
      );
      const result = await removeMember({
        boardId,
        actorId: actor,
        userId: targetId,
      });
      await publish(boardId, actor, result);
      return reply.code(204).send();
    },
  );

  app.post(
    "/boards/:boardId/members/leave",
    authenticate,
    async (request, reply) => {
      const { boardId } = request.params as { boardId: string };
      const actor = userId(request);
      await requireNotDemoAccount(actor);
      await requireRole(actor, boardId, "read");
      const result = await leaveBoard({ boardId, actorId: actor });
      await publish(boardId, actor, result);
      return reply.code(204).send();
    },
  );

  app.delete(
    "/boards/:boardId/invites/:invitationId",
    authenticate,
    async (request, reply) => {
      const { boardId, invitationId } = request.params as {
        boardId: string;
        invitationId: string;
      };
      const actor = userId(request);
      await requireNotDemoAccount(actor);
      await requireRole(
        actor,
        boardId,
        "manage-members",
        "Only board owners can manage members",
      );
      const result = await revokeInvitation({
        boardId,
        actorId: actor,
        invitationId,
      });
      await publish(boardId, actor, result);
      return reply.code(204).send();
    },
  );
}
