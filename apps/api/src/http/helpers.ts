import { and, eq } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import { can, type BoardAction, type BoardRole } from "@flowboard/shared";
import { db, type Executor } from "../db/index.js";
import { memberships } from "../db/schema.js";
import { badRequest, forbidden, unauthorized } from "../errors.js";

export const authenticate = {
  preHandler: async (request: FastifyRequest) => {
    try {
      await request.jwtVerify();
    } catch {
      throw unauthorized("Authentication required");
    }
    // Socket tickets and refresh tokens share signing infrastructure but
    // must never work as access tokens.
    if ((request.user as { kind?: string }).kind !== "access")
      throw unauthorized("Authentication required");
  },
};

export function userId(request: FastifyRequest): string {
  return (request.user as { sub: string }).sub;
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
