import { and, eq, gt, isNull } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import { can, type BoardAction, type BoardRole } from "@flowboard/shared";
import { db, type Executor } from "../db/index.js";
import { memberships, refreshSessions, users } from "../db/schema.js";
import { DEMO_EMAIL } from "../demo-account.js";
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
  const [session] = await db
    .select({ id: refreshSessions.id })
    .from(refreshSessions)
    .where(
      and(
        eq(refreshSessions.id, payload.sid),
        eq(refreshSessions.userId, payload.sub),
        isNull(refreshSessions.revokedAt),
        gt(refreshSessions.expiresAt, new Date()),
      ),
    )
    .limit(1);
  if (!session) throw unauthorized("Authentication required");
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
 * The public demo account is shared by every visitor and its password
 * is published, so it may collaborate on boards (cards, comments, …)
 * but must never change account settings or create persistent access:
 * API tokens, webhooks, invitations, memberships, exports, board
 * deletion, preferences or notification read state would otherwise
 * outlive one visitor and affect all the others. Reads stay allowed
 * so the settings UI can be shown read-only instead of hidden.
 */
export async function requireNotDemoAccount(user: string): Promise<void> {
  const [row] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, user))
    .limit(1);
  if (row?.email === DEMO_EMAIL)
    throw new ApiError(
      403,
      "DEMO_READ_ONLY",
      "The demo account is read-only for account settings and persistent access",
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
