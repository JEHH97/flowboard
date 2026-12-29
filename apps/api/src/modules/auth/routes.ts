import argon2 from "argon2";
import { hashPassword, verifyPassword } from "../../platform/password.js";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { credentialsSchema, getBoardTemplate } from "@flowboard/shared";
import type { ApiConfig } from "../../platform/config.js";
import { db } from "../../platform/db/index.js";
import {
  boards,
  memberships,
  apiTokens,
  refreshSessions,
  users,
  workspaces,
} from "../../platform/db/schema.js";
import { ApiError, conflict, unauthorized } from "../../platform/errors.js";
import {
  parseBody,
  requireNotDemoAccount,
  userId,
  verifyAccessSession,
} from "../../platform/http/helpers.js";
import { applyBoardTemplate, recordBoardCreated } from "../boards/service.js";
import {
  createAuthTokens,
  insertRefreshSession,
  cookieSecure,
  issueTokens,
  refreshCookie,
  setAuthCookies,
} from "./tokens.js";
import { sha256 } from "../../platform/hash.js";
import { requestClientIp } from "../../platform/client-ip.js";
import {
  DEMO_EMAIL,
  isDemoEmail,
  isReservedDemoDomainEmail,
} from "../../platform/demo-account.js";
import {
  canonicalDemoBoardExists,
  createDemoSandbox,
  deleteDemoSandbox,
  purgeExpiredDemoSandboxes,
  seedDemoSprint,
} from "../demo/service.js";

/**
 * Stricter limit for credential endpoints, keyed by IP + account.
 * The public demo identity is the exception in demo mode: entering
 * the demo mints an ephemeral sandbox, visitors often share an IP,
 * and the strict limit would lock the demo itself out after a
 * handful of entries. Real accounts keep the strict limit even in
 * demo mode. Sandbox creation has its own per-IP ceiling below.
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
          // Aligned with /auth/demo-session (20/5min per client IP)
          // and sharing its bucket below, so alternating between
          // the demo login and demo-session cannot double the
          // sandbox-minting budget.
          return config.demoMode &&
            typeof email === "string" &&
            email.toLowerCase() === DEMO_EMAIL
            ? 20
            : 10;
        },
        timeWindow: "5 minutes",
        keyGenerator: (request: FastifyRequest) => {
          const email = (request.body as { email?: unknown } | null)?.email;
          const ip = requestClientIp(request, config);
          if (
            config.demoMode &&
            typeof email === "string" &&
            email.toLowerCase() === DEMO_EMAIL
          )
            return `demo:${ip}`;
          return `${ip}:${typeof email === "string" ? email.toLowerCase() : ""}`;
        },
      },
    },
  };
}

/**
 * Dummy hash verified when the login email does not exist, so the
 * response time does not reveal whether an account is registered
 * (argon2 dominates the handler; skipping it was a timing oracle).
 * Computed once at module load, never awaited until needed.
 */
const dummyPasswordHash = argon2.hash(
  "flowboard-dummy-password-for-timing-parity",
);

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
      // The demo address is reserved even before the seed creates it:
      // registering it first would hijack the public demo identity
      // (and the seed would then reset that account's password).
      if (isReservedDemoDomainEmail(email))
        throw conflict("Email is already registered");
      const displayName = (
        parsed.displayName ??
        email.split("@")[0] ??
        "Member"
      ).slice(0, 100);
      const passwordHash = await hashPassword(parsed.password);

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
        isDemo: false,
      });
    },
  );

  // Ephemeral demo sandbox: every entry clones the canonical Sprint
  // board into a throwaway user. Logout deletes it; the TTL reaps
  // abandoned ones. Nothing a visitor does persists or is shared.
  async function startDemoSession(reply: Parameters<typeof setAuthCookies>[0]) {
    // Hard gate: with demo mode off the demo is off, even if a
    // canonical board from an earlier seed still exists. Existing
    // sandboxes simply expire; no new one is minted either way in.
    if (!config.demoMode)
      throw new ApiError(
        503,
        "DEMO_UNAVAILABLE",
        "The demo is not available on this instance",
      );
    if (!(await canonicalDemoBoardExists())) {
      await seedDemoSprint({
        demoPassword: process.env.DEMO_PASSWORD ?? "flowboard-demo-password",
      });
    }
    await purgeExpiredDemoSandboxes(config.uploadDir).catch(() => undefined);
    const sandbox = await createDemoSandbox();
    await issueTokens(app, reply, config, sandbox.userId);
    return {
      id: sandbox.userId,
      email: DEMO_EMAIL,
      displayName: "Flowboard Demo",
      isDemo: true,
    };
  }

  app.post(
    "/auth/demo-session",
    {
      config: {
        rateLimit: {
          max: 20,
          timeWindow: "5 minutes",
          // Shared bucket with the demo-credential login path.
          keyGenerator: (request: FastifyRequest) =>
            `demo:${requestClientIp(request, config)}`,
        },
      },
    },
    async (_request, reply) => startDemoSession(reply),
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
      if (!user) {
        // Timing parity with the wrong-password path (see above).
        await verifyPassword(await dummyPasswordHash, parsed.password).catch(
          () => false,
        );
        throw unauthorized("Email or password is incorrect");
      }
      if (
        !user.passwordHash ||
        !(await verifyPassword(user.passwordHash, parsed.password))
      )
        throw unauthorized("Email or password is incorrect");
      // The canonical demo account is never signed into: a correct
      // demo credential mints a fresh ephemeral sandbox instead, so
      // the canonical board cannot be mutated by any session.
      if (user.email === DEMO_EMAIL) return startDemoSession(reply);
      // Sandbox/showcase identities are never credential logins,
      // even if a random password somehow leaked.
      if (isDemoEmail(user.email))
        throw unauthorized("Email or password is incorrect");
      await issueTokens(app, reply, config, user.id);
      return {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        isDemo: false,
      };
    },
  );

  app.get("/auth/me", async (request, reply) => {
    try {
      await verifyAccessSession(request);
    } catch {
      // No session at all is a normal state for the bootstrap call, not an
      // error worth a console 401. An expired access token with a refresh
      // cookie still answers 401 so the client refreshes and retries.
      if (!refreshCookie(request)) return reply.send(null);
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
    // isDemo lets the web UI render account/settings read-only for
    // demo sessions instead of hiding them. The ephemeral sandbox
    // address is an implementation detail; show the demo identity.
    const isDemo = isDemoEmail(user.email);
    return {
      ...user,
      email: isDemo ? DEMO_EMAIL : user.email,
      isDemo,
    };
  });

  app.post(
    "/auth/refresh",
    {
      config: {
        rateLimit: {
          // Specific ceiling for session rotation: generous enough
          // for many demo visitors behind one IP refreshing every
          // 15 minutes, far below token-guessing volume.
          max: 60,
          timeWindow: "5 minutes",
          keyGenerator: (request: FastifyRequest) =>
            requestClientIp(request, config),
        },
      },
    },
    async (request, reply) => {
      const token = refreshCookie(request);
      if (!token) throw unauthorized("Refresh session is missing");
      let payload: { sub: string; jti: string; kind: string };
      try {
        payload = app.jwt.verify(token, {
          key: config.refreshTokenSecret,
          algorithms: ["HS256"],
        });
      } catch {
        throw unauthorized("Refresh session is invalid");
      }
      if (payload.kind !== "refresh" || !payload.jti || !payload.sub)
        throw unauthorized("Refresh session is invalid");

      const [account] = await db
        .select({ demoExpiresAt: users.demoExpiresAt })
        .from(users)
        .where(eq(users.id, payload.sub))
        .limit(1);
      if (
        !account ||
        (account.demoExpiresAt && account.demoExpiresAt <= new Date())
      )
        throw unauthorized("Refresh session is invalid");
      const tokens = createAuthTokens(app, config, payload.sub);
      let rotated = false;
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
        if (revoked.length) {
          rotated = true;
          await insertRefreshSession(tx, payload.sub, tokens);
          return;
        }
        // Reuse detection: presenting a token that was already
        // rotated away (its exact session row exists, revoked and
        // unexpired) means the credential leaked or was replayed.
        // Revoke the whole session family for the user, so neither
        // the replay nor the legitimately rotated successor lives.
        const [existing] = await tx
          .select({ revokedAt: refreshSessions.revokedAt })
          .from(refreshSessions)
          .where(
            and(
              eq(refreshSessions.id, payload.jti),
              eq(refreshSessions.tokenHash, sha256(token)),
              eq(refreshSessions.userId, payload.sub),
              gt(refreshSessions.expiresAt, new Date()),
            ),
          )
          .limit(1);
        if (existing?.revokedAt) {
          await tx
            .update(refreshSessions)
            .set({ revokedAt: new Date() })
            .where(
              and(
                eq(refreshSessions.userId, payload.sub),
                isNull(refreshSessions.revokedAt),
              ),
            );
        }
      });
      if (!rotated) throw unauthorized("Refresh session is invalid");
      setAuthCookies(reply, config, tokens);
      return { refreshed: true };
    },
  );

  app.post("/auth/logout", async (request, reply) => {
    // Logout requires a real credential: a valid access token
    // (kind "access") or a live refresh session. Anything else —
    // no cookie, a socket ticket, a forged/expired refresh — is
    // 401 and, crucially, deletes nothing: a demo sandbox must
    // never be discarded by an unauthenticated request that merely
    // presents someone else's identifiers.
    let actorId: string | null = null;
    let sessionId: string | null = null;
    try {
      await request.jwtVerify();
      const payload = request.user as {
        sub?: string;
        sid?: string;
        kind?: string;
      };
      if (payload.kind === "access" && payload.sub) {
        actorId = payload.sub;
        sessionId = payload.sid ?? null;
      }
    } catch {
      // Fall through to the refresh credential below.
    }
    const token = refreshCookie(request);
    if (!actorId && token) {
      try {
        const payload = app.jwt.verify(token, {
          key: config.refreshTokenSecret,
          algorithms: ["HS256"],
        }) as { sub?: string; jti?: string; kind?: string };
        if (payload.kind === "refresh" && payload.sub && payload.jti) {
          const [session] = await db
            .select({ userId: refreshSessions.userId })
            .from(refreshSessions)
            .where(
              and(
                eq(refreshSessions.id, payload.jti),
                eq(refreshSessions.tokenHash, sha256(token)),
                eq(refreshSessions.userId, payload.sub),
                isNull(refreshSessions.revokedAt),
                gt(refreshSessions.expiresAt, new Date()),
              ),
            )
            .limit(1);
          if (session) {
            actorId = session.userId;
            sessionId = payload.jti;
          }
        }
      } catch {
        // Invalid refresh credential: handled by the 401 below.
      }
    }
    if (!actorId) throw unauthorized("Authentication required");
    if (token)
      await db
        .update(refreshSessions)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(refreshSessions.tokenHash, sha256(token)),
            eq(refreshSessions.userId, actorId),
          ),
        );
    // Also revoke by the access token's session id, so logout kills
    // the session even if the refresh cookie is already gone.
    if (sessionId)
      await db
        .update(refreshSessions)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(refreshSessions.id, sessionId),
            eq(refreshSessions.userId, actorId),
          ),
        );
    const options = {
      path: "/",
      httpOnly: true,
      secure: cookieSecure(config, request),
      sameSite: "lax" as const,
    };
    reply
      .clearCookie("access_token", options)
      .clearCookie("refresh_token", options)
      // The refresh cookie is path-scoped now; clear that one too
      // (and the legacy root one above for older sessions).
      .clearCookie("refresh_token", { ...options, path: "/api/auth" });
    // Leaving the demo discards the sandbox whole; the next entry
    // starts from the pristine canonical clone again.
    await deleteDemoSandbox(actorId, config.uploadDir).catch(() => undefined);
    return { loggedOut: true };
  });
  // Profile: display name only. Demo identity is not editable.
  app.patch("/auth/profile", async (request) => {
    await verifyAccessSession(request);
    const parsed = parseBody(
      z.object({ displayName: z.string().trim().min(1).max(100) }),
      request.body,
      "Invalid profile details",
    );
    await requireNotDemoAccount(userId(request));
    const [user] = await db
      .update(users)
      .set({ displayName: parsed.displayName })
      .where(eq(users.id, userId(request)))
      .returning({
        id: users.id,
        email: users.email,
        displayName: users.displayName,
      });
    return user ? { ...user, isDemo: false } : user;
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
          newPassword: z.string().min(10).max(200),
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
      await requireNotDemoAccount(user.id);
      if (
        !user.passwordHash ||
        !(await verifyPassword(user.passwordHash, parsed.currentPassword))
      )
        throw unauthorized("Current password is incorrect");
      const passwordHash = await hashPassword(parsed.newPassword);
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
        // A password change is a credential-compromise response:
        // personal API tokens die with the old password too.
        await tx
          .update(apiTokens)
          .set({ revokedAt: new Date() })
          .where(
            and(eq(apiTokens.userId, user.id), isNull(apiTokens.revokedAt)),
          );
        await insertRefreshSession(tx, user.id, tokens);
      });
      setAuthCookies(reply, config, tokens);
      return { changed: true };
    },
  );
}
