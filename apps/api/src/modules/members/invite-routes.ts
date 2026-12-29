import { randomBytes } from "node:crypto";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  inviteSchema,
  MEMBER_MAX_PENDING_INVITATIONS,
} from "@flowboard/shared";
import type { ApiConfig } from "../../platform/config.js";
import { enqueueJob } from "../../platform/jobs.js";
import { inviteMailJobPayload } from "../../platform/mail/job-payload.js";
import { db } from "../../platform/db/index.js";
import {
  boards,
  invitations,
  memberships,
  users,
} from "../../platform/db/schema.js";
import {
  ApiError,
  badRequest,
  conflict,
  forbidden,
  notFound,
  unauthorized,
} from "../../platform/errors.js";
import { isReservedDemoDomainEmail } from "../../platform/demo-account.js";
import {
  authenticate,
  parseBody,
  requireNotDemoAccount,
  requireRole,
  requireVerifiedEmail,
  userId,
  verifyAccessSession,
} from "../../platform/http/helpers.js";
import { sha256 } from "../../platform/hash.js";
import { requestClientIp } from "../../platform/client-ip.js";
import { refreshCookie } from "../auth/service.js";
import {
  publishMutationWithActivity,
  recordActivity,
} from "../activity/service.js";
import {
  allocateBoardSeq,
  type RealtimeHub,
} from "../../platform/realtime/hub.js";

/**
 * Invitation anti-spam: at most 3 invitations per board+recipient
 * per hour. Re-inviting replaces the link, so without this an owner
 * (or a compromised owner session) could flood one inbox with mail.
 * In-memory is enough for the single-instance deployment; the map
 * is pruned opportunistically so it cannot grow without bound.
 */
const inviteAttempts = new Map<string, number[]>();
const INVITE_LIMIT = 3;
/** Per-sender ceiling across every board/recipient, same window. */
const INVITE_SENDER_LIMIT = 30;
const INVITE_WINDOW_MS = 60 * 60 * 1000;
/** Generous board-size ceiling, enforced when an invite is accepted. */
export const BOARD_MAX_MEMBERS = 200;

function assertInviteRate(
  boardId: string,
  email: string,
  senderId: string,
): void {
  const now = Date.now();
  if (inviteAttempts.size > 1000)
    for (const [key, stamps] of inviteAttempts)
      if (!stamps.some((stamp) => stamp > now - INVITE_WINDOW_MS))
        inviteAttempts.delete(key);
  const recentFor = (key: string) =>
    (inviteAttempts.get(key) ?? []).filter(
      (stamp) => stamp > now - INVITE_WINDOW_MS,
    );
  const recipientKey = `${boardId}:${email}`;
  const senderKey = `sender:${senderId}`;
  const recipientRecent = recentFor(recipientKey);
  const senderRecent = recentFor(senderKey);
  if (recipientRecent.length >= INVITE_LIMIT)
    throw new ApiError(
      429,
      "RATE_LIMITED",
      "Too many invitations to this email for this board; try again later",
    );
  if (senderRecent.length >= INVITE_SENDER_LIMIT)
    throw new ApiError(
      429,
      "RATE_LIMITED",
      "Too many invitations sent; try again later",
    );
  recipientRecent.push(now);
  senderRecent.push(now);
  inviteAttempts.set(recipientKey, recipientRecent);
  inviteAttempts.set(senderKey, senderRecent);
}

export function registerInviteRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  realtime: RealtimeHub,
) {
  app.post("/boards/:boardId/invites", authenticate, async (request, reply) => {
    const { boardId } = request.params as { boardId: string };
    const parsed = parseBody(inviteSchema, request.body, "Invalid invitation");
    await requireNotDemoAccount(userId(request));
    await requireVerifiedEmail(config, userId(request));
    if (isReservedDemoDomainEmail(parsed.email.toLowerCase()))
      throw forbidden("The demo account cannot be invited to a board");
    await requireRole(
      userId(request),
      boardId,
      "invite",
      "Only board owners can invite",
    );
    const token = randomBytes(32).toString("base64url");
    const tokenHash = sha256(token);
    const email = parsed.email.toLowerCase();
    assertInviteRate(boardId, email, userId(request));
    // Built once, before the transaction, from operator configuration
    // (APP_PUBLIC_URL, else first WEB_ORIGIN) — never the Host header —
    // so the emailed link and the response link are identical.
    const inviteUrl = `${config.appPublicUrl}/invite/${token}`;
    await db.transaction(async (tx) => {
      // Lock the board row so the pending-invitation cap is exact
      // under concurrent invites (same serialisation point as
      // member mutations and sequence allocation).
      const [board] = await tx
        .select({ id: boards.id })
        .from(boards)
        .where(eq(boards.id, boardId))
        .limit(1)
        .for("update");
      if (!board) throw notFound("Board not found");
      // Expired invitations are dead weight; clear them for this
      // board so the panel and the cap only ever see live invites.
      await tx
        .delete(invitations)
        .where(
          and(
            eq(invitations.boardId, boardId),
            lt(invitations.expiresAt, new Date()),
          ),
        );
      // One live link per email: re-inviting replaces the previous
      // invitation, so an old forwarded link stops working instead
      // of multiplying valid tokens for the same person.
      await tx
        .delete(invitations)
        .where(
          and(eq(invitations.boardId, boardId), eq(invitations.email, email)),
        );
      const [countRow] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(invitations)
        .where(
          and(
            eq(invitations.boardId, boardId),
            gt(invitations.expiresAt, new Date()),
          ),
        );
      if ((countRow?.count ?? 0) >= MEMBER_MAX_PENDING_INVITATIONS)
        throw conflict(
          `This board already has ${MEMBER_MAX_PENDING_INVITATIONS} pending invitations (the maximum). Revoke one before inviting more people.`,
        );
      await tx.insert(invitations).values({
        boardId,
        email,
        role: parsed.role,
        tokenHash,
        expiresAt: new Date(Date.now() + 7 * 86400000),
      });
      // The message text carries the invite link (and therefore the
      // token), so it is stored encrypted under a key derived from
      // the instance secret while the job is pending; jobs.ts also
      // redacts the payload at terminal state. inviteTokenHash lets
      // the handler verify the invitation is still live before
      // sending, so a revoked/replaced/expired invitation never
      // produces a working emailed link.
      await enqueueJob(
        tx,
        "mail.send",
        inviteMailJobPayload(config.refreshTokenSecret, {
          to: email,
          subject: "You were invited to a Flowboard board",
          text:
            `You were invited to join a Flowboard board as ${parsed.role}.\n\n` +
            `Open this link to accept the invitation:\n${inviteUrl}\n\n` +
            "It expires in 7 days. If you were not expecting this " +
            "invitation, you can ignore this email.",
          inviteTokenHash: tokenHash,
        }),
      );
    });
    return reply.code(201).send({ inviteUrl });
  });

  app.post(
    "/invites/:token/accept",
    {
      config: {
        rateLimit: {
          // Specific ceiling for token redemption attempts.
          max: 30,
          timeWindow: "5 minutes",
          keyGenerator: (request: FastifyRequest) =>
            requestClientIp(request, config),
        },
      },
    },
    async (request, reply) => {
      const { token } = request.params as { token: string };
      if (token.length > 128) throw badRequest("Invalid invitation");
      try {
        await verifyAccessSession(request);
      } catch {
        // Anonymous invitee is the normal first step, not a console 401.
        // With a refresh cookie, answer 401 so the client refreshes first.
        if (!refreshCookie(request))
          return reply.send({ accepted: false, needsAuth: true });
        throw unauthorized("Authentication required");
      }
      const user = userId(request);
      // A demo sandbox must never join other boards: membership is
      // persistent access, and the sandbox is disposable.
      await requireNotDemoAccount(user);
      const result = await db.transaction(async (tx) => {
        const [account] = await tx
          .select()
          .from(users)
          .where(eq(users.id, user))
          .limit(1);
        // Lock the invitation so concurrent accepts cannot both consume it.
        const [invite] = await tx
          .select()
          .from(invitations)
          .where(eq(invitations.tokenHash, sha256(token)))
          .limit(1)
          .for("update");
        if (
          !account ||
          !invite ||
          invite.expiresAt < new Date() ||
          account.email !== invite.email
        )
          throw notFound("Invitation is invalid or expired");
        if (config.authEmailEnabled && !account.emailVerifiedAt)
          throw new ApiError(
            403,
            "EMAIL_NOT_VERIFIED",
            "Verify your email before accepting this invitation",
          );
        // Accepting an invite must never downgrade an existing membership
        // (an owner opening their own viewer invite stays owner).
        const [existing] = await tx
          .select({ role: memberships.role })
          .from(memberships)
          .where(
            and(
              eq(memberships.userId, user),
              eq(memberships.boardId, invite.boardId),
            ),
          )
          .limit(1);
        if (!existing) {
          const [memberCount] = await tx
            .select({ count: sql<number>`count(*)::int` })
            .from(memberships)
            .where(eq(memberships.boardId, invite.boardId));
          if ((memberCount?.count ?? 0) >= BOARD_MAX_MEMBERS)
            throw conflict(
              `This board already has ${BOARD_MAX_MEMBERS} members (the maximum).`,
            );
        }
        const rank = { viewer: 0, editor: 1, owner: 2 } as const;
        const role =
          existing &&
          rank[existing.role as keyof typeof rank] >
            rank[invite.role as keyof typeof rank]
            ? existing.role
            : invite.role;
        await tx
          .insert(memberships)
          .values({ userId: user, boardId: invite.boardId, role })
          .onConflictDoUpdate({
            target: [memberships.userId, memberships.boardId],
            set: { role },
          });
        await tx.delete(invitations).where(eq(invitations.id, invite.id));
        // Re-accepting as an existing member is not a new join: no
        // activity entry, and only the member.joined seq is reserved.
        const seq = await allocateBoardSeq(
          tx,
          invite.boardId,
          existing ? 1 : 2,
        );
        const activity =
          seq !== null && !existing
            ? await recordActivity(tx, {
                boardId: invite.boardId,
                actorId: user,
                entityType: "member",
                entityId: user,
                action: "member.joined",
                metadata: {
                  memberName: account.displayName,
                  role,
                },
                seq: seq + 1,
              })
            : null;
        return {
          accepted: true,
          boardId: invite.boardId,
          role,
          seq,
          activity,
          member: {
            id: account.id,
            email: account.email,
            displayName: account.displayName.slice(0, 100),
            role: role as "owner" | "editor" | "viewer",
          },
        };
      });
      if (result.seq !== null)
        await publishMutationWithActivity(
          realtime,
          result.boardId,
          result.seq,
          user,
          { type: "member.joined", member: result.member },
          result.activity,
        );
      return {
        accepted: result.accepted,
        boardId: result.boardId,
        role: result.role,
      };
    },
  );
}
