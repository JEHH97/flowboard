import { and, eq, gt, isNull } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import type { ApiConfig } from "../config.js";
import { can, type BoardAction, type BoardRole } from "@flowboard/shared";
import { db, type Executor } from "../db/index.js";
import { memberships, refreshSessions, users } from "../db/schema.js";
import {
  DEMO_SANDBOX_ACTIVITY_THROTTLE_MINUTES,
  demoSandboxEffectiveExpiry,
  isDemoEmail,
} from "../demo-account.js";
import { ApiError, badRequest, forbidden, unauthorized } from "../errors.js";

/**
 * Verifies the access cookie AND that its refresh session is still
 * alive. Access tokens carry the session id (`sid`), so logout and
 * refresh rotation revoke captured access tokens immediately instead
 * of leaving them valid for the rest of their 15 minutes. Tokens
 * minted before this binding (no `sid`) are rejected; the client
 * refreshes once and receives a bound pair.
 */
export async function verifyAccessSession(
  request: FastifyRequest,
): Promise<void> {
  await request.jwtVerify();
  // Socket tickets and refresh tokens share signing infrastructure but
  // must never work as access tokens.
  const payload = request.user as { kind?: string; sid?: string; sub?: string };
  if (payload.kind !== "access" || !payload.sid || !payload.sub)
    throw unauthorized("Authentication required");
  const now = new Date();
  const [session] = await db
    .select({
      id: refreshSessions.id,
      demoExpiresAt: users.demoExpiresAt,
      demoLastActivityAt: users.demoLastActivityAt,
      demoAbsoluteExpiresAt: users.demoAbsoluteExpiresAt,
    })
    .from(refreshSessions)
    .innerJoin(users, eq(users.id, refreshSessions.userId))
    .where(
      and(
        eq(refreshSessions.id, payload.sid),
        eq(refreshSessions.userId, payload.sub),
        isNull(refreshSessions.revokedAt),
        gt(refreshSessions.expiresAt, now),
      ),
    )
    .limit(1);
  if (!session) throw unauthorized("Authentication required");
  // An expired demo sandbox is dead even if its tokens have not aged
  // out; cleanup deletes the rows, this keeps it unusable meanwhile.
  if (session.demoExpiresAt && session.demoExpiresAt <= now)
    throw unauthorized("Authentication required");
  if (session.demoExpiresAt) {
    // Authenticated HTTP activity renews the idle window, throttled
    // to one write per few minutes and never past the absolute cap.
    // Token refresh and the realtime heartbeat deliberately do not
    // pass through here, so an abandoned open tab cannot keep its
    // sandbox alive; minting a fresh socket ticket does count.
    const absoluteExpiresAt =
      session.demoAbsoluteExpiresAt ?? session.demoExpiresAt;
    const lastActivity = session.demoLastActivityAt;
    const throttleMs = DEMO_SANDBOX_ACTIVITY_THROTTLE_MINUTES * 60_000;
    if (!lastActivity || now.getTime() - lastActivity.getTime() >= throttleMs) {
      const nextExpiry = demoSandboxEffectiveExpiry(now, absoluteExpiresAt);
      if (nextExpiry > session.demoExpiresAt)
        await db
          .update(users)
          .set({
            demoExpiresAt: nextExpiry,
            demoLastActivityAt: now,
            demoAbsoluteExpiresAt: absoluteExpiresAt,
          })
          .where(and(eq(users.id, payload.sub), gt(users.demoExpiresAt, now)));
    }
  }
}

export const authenticate = {
  preHandler: async (request: FastifyRequest) => {
    try {
      await verifyAccessSession(request);
    } catch {
      throw unauthorized("Authentication required");
    }
  },
};

export function userId(request: FastifyRequest): string {
  return (request.user as { sub: string }).sub;
}

/**
 * Demo sessions (canonical account and ephemeral sandboxes) may use
 * board content freely — create, edit and delete boards, cards,
 * comments, columns, labels, templates — because a sandbox is
 * discarded on logout/TTL. What stays blocked is identity and
 * persistent access: profile, password, preferences, API tokens,
 * webhooks, invitations and membership changes. Reads stay allowed
 * so the settings UI can be shown read-only instead of hidden.
 */
export async function requireNotDemoAccount(user: string): Promise<void> {
  const [row] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, user))
    .limit(1);
  if (isDemoEmail(row?.email))
    throw new ApiError(
      403,
      "DEMO_READ_ONLY",
      "The demo account is read-only for account settings and persistent access",
    );
}

/** Email-bound persistent access requires a verified mailbox when auth email is on. */
export async function requireVerifiedEmail(
  config: ApiConfig,
  user: string,
): Promise<void> {
  if (!config.authEmailEnabled) return;
  const [row] = await db
    .select({ emailVerifiedAt: users.emailVerifiedAt })
    .from(users)
    .where(eq(users.id, user))
    .limit(1);
  if (!row?.emailVerifiedAt)
    throw new ApiError(
      403,
      "EMAIL_NOT_VERIFIED",
      "Verify your email before continuing",
    );
}

export async function getRole(
  executor: Executor,
  user: string,
  boardId: string,
): Promise<BoardRole | null> {
  const [member] = await executor
    .select({ role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.userId, user), eq(memberships.boardId, boardId)))
    .limit(1);
  return member?.role === "owner" ||
    member?.role === "editor" ||
    member?.role === "viewer"
    ? member.role
    : null;
}

export async function requireRole(
  user: string,
  boardId: string,
  action: BoardAction,
  message = "Board access denied",
): Promise<BoardRole> {
  const role = await getRole(db, user, boardId);
  if (!can(role, action)) throw forbidden(message);
  return role as BoardRole;
}

export function parseBody<T>(
  schema: {
    safeParse: (
      value: unknown,
    ) => { success: true; data: T } | { success: false };
  },
  body: unknown,
  message: string,
): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw badRequest(message);
  return parsed.data;
}

/**
 * Strict page-limit parsing: a present limit must be an integer in
 * range. NaN, fractional or out-of-range values are a 400, never a
 * silently clamped page (which hid client bugs and could turn
 * `limit=abc` into an unbounded-looking default).
 */
export function parsePageLimit(
  raw: string | undefined,
  fallback: number,
  max: number,
): number {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) throw badRequest("Invalid limit");
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > max)
    throw badRequest("Invalid limit");
  return value;
}
