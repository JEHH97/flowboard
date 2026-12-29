import argon2 from "argon2";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { credentialsSchema, getBoardTemplate } from "@flowboard/shared";
import type { ApiConfig } from "../../platform/config.js";
import { db } from "../../platform/db/index.js";
import {
  boards,
  memberships,
  refreshSessions,
  users,
  workspaces,
} from "../../platform/db/schema.js";
import { conflict, forbidden, unauthorized } from "../../platform/errors.js";
import {
  parseBody,
  userId,
  verifyAccessSession,
} from "../../platform/http/helpers.js";
import { applyBoardTemplate, recordBoardCreated } from "../boards/service.js";
import {
  createAuthTokens,
  insertRefreshSession,
  cookieSecure,
  issueTokens,
  setAuthCookies,
} from "./tokens.js";
import { sha256 } from "../../platform/hash.js";
import { DEMO_EMAIL } from "../../platform/demo-account.js";

/**
 * Stricter limit for credential endpoints, keyed by IP + account.
 * The public demo account is the exception in demo mode: its
 * password is published by design, every visitor shares the same
 * account (and often an IP), and the strict limit would lock the
 * demo itself out after a handful of entries. Real accounts keep
 * the strict limit even in demo mode.
 */
function credentialRateLimit(config: ApiConfig) {
  return {
    config: {
      rateLimit: {
        // preHandler, not the default onRequest: the JSON body is
        // not parsed yet on onRequest, so the email below would
        // always be undefined and keying would degrade to IP-only.
        hook: "preHandler" as const,
        max: (request: FastifyRequest) => {
          const email = (request.body as { email?: unknown } | null)?.email;
          return config.demoMode &&
            typeof email === "string" &&
            email.toLowerCase() === DEMO_EMAIL
            ? 100
            : 10;
        },
        timeWindow: "5 minutes",
        keyGenerator: (request: FastifyRequest) => {
          const email = (request.body as { email?: unknown } | null)?.email;
          return `${request.ip}:${typeof email === "string" ? email.toLowerCase() : ""}`;
        },
      },
    },
  };
}

function isUniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: string; cause?: { code?: string } };
  return candidate.code === "23505" || candidate.cause?.code === "23505";
}

export function registerAuthRoutes(app: FastifyInstance, config: ApiConfig) {
  app.post(
    "/auth/register",
    credentialRateLimit(config),
    async (request, reply) => {
      const parsed = parseBody(
        credentialsSchema.extend({
          displayName: z.string().trim().min(1).max(100).optional(),
        }),
        request.body,
        "Invalid registration details",
      );
      const email = parsed.email.toLowerCase();
      const displayName = (
        parsed.displayName ??
        email.split("@")[0] ??
        "Member"
      ).slice(0, 100);
      const passwordHash = await argon2.hash(parsed.password);

      let created;
      try {
        created = await db.transaction(async (tx) => {
          const [user] = await tx
            .insert(users)
            .values({ email, passwordHash, displayName })
            .returning();
          if (!user) throw new Error("Could not create account");
          const [workspace] = await tx
            .insert(workspaces)
            .values({ name: `${displayName}'s workspace`, ownerId: user.id })
            .returning();
          if (!workspace) throw new Error("Could not create workspace");
          const [board] = await tx
            .insert(boards)
            .values({ workspaceId: workspace.id, name: "My first board" })
            .returning();
          if (!board) throw new Error("Could not create board");
          await tx
            .insert(memberships)
            .values({ userId: user.id, boardId: board.id, role: "owner" });
          // Phase 3e decision: a new account's first board starts as
          // Simple Kanban with its sample cards instead of an empty
          // board, so the first screen already shows how Flowboard
          // flows (columns, labels, cards to drag and open). The name
          // stays "My first board"; renaming or archiving the samples
          // takes seconds, and blank boards remain one choice away in
          // the New board gallery. Seeded in this same transaction, so
          // registration never leaves a half-made first board.
          const template = getBoardTemplate("simple-kanban");
          if (!template) throw new Error("Simple Kanban template missing");
          await applyBoardTemplate(tx, board.id, template, true, user.id);
          await recordBoardCreated(tx, {
            boardId: board.id,
            actorId: user.id,
            name: board.name,
            template,
            includeSampleCards: true,
          });
          const tokens = createAuthTokens(app, config, user.id);
          await insertRefreshSession(tx, user.id, tokens);
          return { user, tokens };
        });
      } catch (error) {
        if (isUniqueViolation(error))
          throw conflict("Email is already registered");
        throw error;
      }

      setAuthCookies(reply, config, created.tokens);
      return reply.code(201).send({
        id: created.user.id,
        email: created.user.email,
        displayName: created.user.displayName,
      });
    },
  );

  app.post(
    "/auth/login",
    credentialRateLimit(config),
    async (request, reply) => {
      const parsed = parseBody(
        credentialsSchema,
        request.body,
        "Invalid credentials",
      );
      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.email, parsed.email.toLowerCase()))
        .limit(1);
      if (!user || !(await argon2.verify(user.passwordHash, parsed.password)))
        throw unauthorized("Email or password is incorrect");
      await issueTokens(app, reply, config, user.id);
      return { id: user.id, email: user.email, displayName: user.displayName };
    },
  );

  app.get("/auth/me", async (request, reply) => {
    try {
      await verifyAccessSession(request);
    } catch {
      // No session at all is a normal state for the bootstrap call, not an
      // error worth a console 401. An expired access token with a refresh
      // cookie still answers 401 so the client refreshes and retries.
      if (!request.cookies.refresh_token) return reply.send(null);
      throw unauthorized("Authentication required");
    }
    const [user] = await db
      .select({
        id: users.id,
        email: users.email,
        displayName: users.displayName,
      })
      .from(users)
      .where(eq(users.id, userId(request)))
      .limit(1);
    if (!user) throw unauthorized("Authentication required");
    return user;
  });

  app.post("/auth/refresh", async (request, reply) => {
    const token = request.cookies.refresh_token;
    if (!token) throw unauthorized("Refresh session is missing");
    let payload: { sub: string; jti: string; kind: string };
    try {
      payload = app.jwt.verify(token, { key: config.refreshTokenSecret });
    } catch {
      throw unauthorized("Refresh session is invalid");
    }
    if (payload.kind !== "refresh" || !payload.jti || !payload.sub)
      throw unauthorized("Refresh session is invalid");

    const tokens = createAuthTokens(app, config, payload.sub);
    await db.transaction(async (tx) => {
      // Atomic rotation: only the first concurrent request can revoke the
      // old session; reusing the same refresh token always loses.
      const revoked = await tx
        .update(refreshSessions)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(refreshSessions.id, payload.jti),
            eq(refreshSessions.tokenHash, sha256(token)),
            eq(refreshSessions.userId, payload.sub),
            isNull(refreshSessions.revokedAt),
            gt(refreshSessions.expiresAt, new Date()),
          ),
        )
        .returning({ id: refreshSessions.id });
      if (!revoked.length) throw unauthorized("Refresh session is invalid");
      await insertRefreshSession(tx, payload.sub, tokens);
    });
    setAuthCookies(reply, config, tokens);
    return { refreshed: true };
  });

  app.post("/auth/logout", async (request, reply) => {
    const token = request.cookies.refresh_token;
    if (token)
      await db
        .update(refreshSessions)
        .set({ revokedAt: new Date() })
        .where(eq(refreshSessions.tokenHash, sha256(token)));
    // Also revoke by the access token's session id, so logout kills
    // the session even if the refresh cookie is already gone. Access
    // tokens are bound to their session (see verifyAccessSession), so
    // a captured access cookie stops working the moment this lands.
    try {
      await request.jwtVerify();
      const sid = (request.user as { sid?: string }).sid;
      if (sid)
        await db
          .update(refreshSessions)
          .set({ revokedAt: new Date() })
          .where(eq(refreshSessions.id, sid));
    } catch {
      // No (valid) access cookie: nothing more to revoke.
    }
    const options = {
      path: "/",
      httpOnly: true,
      secure: cookieSecure(config, request),
      sameSite: "lax" as const,
    };
    reply
      .clearCookie("access_token", options)
      .clearCookie("refresh_token", options);
    return { loggedOut: true };
  });
  // Profile: display name only. The public demo account is shared by
  // every visitor, so its identity is not editable.
  app.patch("/auth/profile", async (request) => {
    await verifyAccessSession(request);
    const parsed = parseBody(
      z.object({ displayName: z.string().trim().min(1).max(100) }),
      request.body,
      "Invalid profile details",
    );
    const [current] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, userId(request)))
      .limit(1);
    if (!current) throw unauthorized("Authentication required");
    if (current.email === DEMO_EMAIL)
      throw forbidden("The demo account profile cannot be changed");
    const [user] = await db
      .update(users)
      .set({ displayName: parsed.displayName })
      .where(eq(users.id, userId(request)))
      .returning({
        id: users.id,
        email: users.email,
        displayName: users.displayName,
      });
    return user;
  });

  // Password change verifies the current password, revokes every
  // existing session and issues a fresh one for this browser, so a
  // captured session dies with the old password.
  app.post(
    "/auth/change-password",
    credentialRateLimit(config),
    async (request, reply) => {
      await verifyAccessSession(request);
      const parsed = parseBody(
        z.object({
          currentPassword: z.string().min(1).max(200),
          newPassword: z.string().min(8).max(200),
        }),
        request.body,
        "Invalid password details",
      );
      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.id, userId(request)))
        .limit(1);
      if (!user) throw unauthorized("Authentication required");
      if (user.email === DEMO_EMAIL)
        throw forbidden("The demo account password cannot be changed");
      if (!(await argon2.verify(user.passwordHash, parsed.currentPassword)))
        throw unauthorized("Current password is incorrect");
      const passwordHash = await argon2.hash(parsed.newPassword);
      const tokens = createAuthTokens(app, config, user.id);
      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({ passwordHash })
          .where(eq(users.id, user.id));
        await tx
          .update(refreshSessions)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(refreshSessions.userId, user.id),
              isNull(refreshSessions.revokedAt),
            ),
          );
        await insertRefreshSession(tx, user.id, tokens);
      });
      setAuthCookies(reply, config, tokens);
      return { changed: true };
    },
  );
}
