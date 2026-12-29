import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import { isLocalNetworkHost, type ApiConfig } from "../../platform/config.js";
import { db, type Executor } from "../../platform/db/index.js";
import { sha256 } from "../../platform/hash.js";
import { refreshSessions } from "../../platform/db/schema.js";

export interface AuthTokens {
  access: string;
  refresh: string;
  sessionId: string;
  refreshExpiresAt: Date;
}

export function createAuthTokens(
  app: FastifyInstance,
  config: ApiConfig,
  userId: string,
): AuthTokens {
  const sessionId = randomUUID();
  const refreshExpiresAt = new Date(Date.now() + 30 * 86400000);
  return {
    // The access token carries its refresh-session id (`sid`) so the
    // API can revoke it immediately on logout or rotation instead of
    // honouring a captured token until its 15-minute expiry.
    access: app.jwt.sign(
      { sub: userId, kind: "access", sid: sessionId },
      { algorithm: "HS256" },
    ),
    refresh: app.jwt.sign(
      { sub: userId, jti: sessionId, kind: "refresh" },
      { key: config.refreshTokenSecret, expiresIn: "30d", algorithm: "HS256" },
    ),
    sessionId,
    refreshExpiresAt,
  };
}

export async function insertRefreshSession(
  executor: Executor,
  userId: string,
  tokens: AuthTokens,
): Promise<void> {
  await executor.insert(refreshSessions).values({
    id: tokens.sessionId,
    userId,
    tokenHash: sha256(tokens.refresh),
    expiresAt: tokens.refreshExpiresAt,
  });
}

/**
 * Secure cookies on https (production), but a locally hosted stack is
 * reached over plain http on a LAN/Tailscale address — a Secure cookie
 * would silently never be stored there and login would loop. Only a
 * local-network Host over http in local mode drops the flag; public
 * production hosts always keep it.
 */
export function cookieSecure(
  config: ApiConfig,
  request: {
    protocol: string;
    hostname: string;
    headers?: { origin?: string };
  },
): boolean {
  if (request.protocol === "https") return true;
  if (!config.isProduction) return false;
  if (!config.allowLocalOrigins) return true;
  // Behind the web container's /api proxy the API sees Host api:4000;
  // the browser Origin carries the address the user actually used.
  let originHost = "";
  try {
    originHost = request.headers?.origin
      ? new URL(request.headers.origin).hostname
      : "";
  } catch {
    originHost = "";
  }
  return !(
    isLocalNetworkHost(request.hostname) ||
    (originHost && isLocalNetworkHost(originHost))
  );
}

export function setAuthCookies(
  reply: FastifyReply,
  config: ApiConfig,
  tokens: AuthTokens,
): void {
  const secure = cookieSecure(config, reply.request);
  reply.setCookie("access_token", tokens.access, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: 900,
  });
  reply.setCookie("refresh_token", tokens.refresh, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    maxAge: 2592000,
  });
}

export async function issueTokens(
  app: FastifyInstance,
  reply: FastifyReply,
  config: ApiConfig,
  userId: string,
): Promise<void> {
  const tokens = createAuthTokens(app, config, userId);
  await insertRefreshSession(db, userId, tokens);
  setAuthCookies(reply, config, tokens);
}
