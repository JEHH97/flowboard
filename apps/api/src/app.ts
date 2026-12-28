import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import jwt from "@fastify/jwt";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import { sql } from "drizzle-orm";
import { loadConfig, type ApiConfig } from "./config.js";
import { db } from "./db/index.js";
import { ApiError, errorHandler, notFoundHandler } from "./errors.js";
import { loggerOptions } from "./logger.js";
import { registerArchiveRoutes } from "./routes/archive.js";
import { registerAutomationRoutes } from "./routes/automations.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerBoardRoutes } from "./routes/boards.js";
import { registerCardRoutes } from "./routes/cards.js";
import { registerChecklistRoutes } from "./routes/checklists.js";
import { registerCommentRoutes } from "./routes/comments.js";
import { registerColumnRoutes } from "./routes/columns.js";
import { registerInviteRoutes } from "./routes/invites.js";
import { registerLiveRoutes } from "./routes/live.js";
import { registerMemberRoutes } from "./routes/members.js";
import { registerCollaborationRoutes } from "./routes/collaboration.js";
import { RealtimeHub } from "./services/realtime.js";

export interface BuildAppOptions {
  config?: ApiConfig;
  /** Test seam: inject a hub with short presence TTLs / fixed instance id. */
  realtimeHub?: RealtimeHub;
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export async function buildApp(
  options: BuildAppOptions = {},
): Promise<FastifyInstance> {
  const config = options.config ?? loadConfig();
  const app = Fastify({
    logger: loggerOptions(config),
    trustProxy: config.trustProxy,
    requestIdHeader: "x-request-id",
    genReqId: () => randomUUID(),
  });

  // Action endpoints (refresh, logout, invite accept) are POSTs without a
  // body; browsers still send a JSON content type, which Fastify would
  // otherwise reject as an empty JSON payload.
  app.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (_request, body, done) => {
      const text = typeof body === "string" ? body.trim() : "";
      if (!text) return done(null, {});
      try {
        done(null, JSON.parse(text));
      } catch {
        done(new ApiError(400, "BAD_REQUEST", "Invalid JSON body"), undefined);
      }
    },
  );

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(notFoundHandler);

  app.addHook("onSend", async (request, reply) => {
    reply.header("x-request-id", request.id);
  });

  // CSRF defense for cookie-authenticated mutations: browsers always send
  // Origin on cross-site POSTs, so reject origins outside the allowlist.
  // Requests without an Origin header (curl, tests, server-to-server) are
  // not browser-driven and keep working.
  // Malformed ids in the path are a client error, not a Postgres 500.
  const UUID_PARAMS = [
    "boardId",
    "cardId",
    "columnId",
    "labelId",
    "commentId",
    "itemId",
    "automationId",
    "userId",
    "invitationId",
    "notificationId",
    "transferId",
  ];
  const UUID_PATTERN =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  app.addHook("preHandler", async (request) => {
    const params = (request.params ?? {}) as Record<string, unknown>;
    for (const name of UUID_PARAMS) {
      const value = params[name];
      if (typeof value === "string" && !UUID_PATTERN.test(value))
        throw new ApiError(400, "BAD_REQUEST", `Invalid ${name}`);
    }
  });

  app.addHook("preHandler", async (request) => {
    if (!MUTATING_METHODS.has(request.method)) return;
    const origin = request.headers.origin;
    if (origin && !config.webOrigins.includes(origin))
      throw new ApiError(403, "FORBIDDEN_ORIGIN", "Origin is not allowed");
    if (request.headers["sec-fetch-site"] === "cross-site")
      throw new ApiError(403, "FORBIDDEN_ORIGIN", "Origin is not allowed");
  });

  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  });
  await app.register(cookie);
  await app.register(cors, {
    origin: config.webOrigins,
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"],
  });
  await app.register(jwt, {
    secret: config.jwtSecret,
    cookie: { cookieName: "access_token", signed: false },
    sign: { expiresIn: "15m" },
  });
  // Generous global ceiling: a realtime board legitimately makes several
  // requests per remote event and per client, and demo visitors may share
  // an IP. Credential endpoints keep their own strict limit (10/5min).
  await app.register(rateLimit, { max: 600, timeWindow: "1 minute" });
  await app.register(websocket);

  // Realtime hub: in-memory single-instance by default, Redis pub/sub +
  // presence when REDIS_URL is set. Started before routes so a
  // REDIS_REQUIRED deployment fails fast instead of serving degraded.
  const realtime = options.realtimeHub ?? new RealtimeHub(config, app.log);
  await realtime.start();
  app.addHook("onClose", async () => {
    await realtime.close();
  });

  app.get("/health", async () => ({ status: "ok" }));
  app.get("/ready", async (_request, reply) => {
    try {
      await db.execute(sql`select 1`);
    } catch {
      return reply.code(503).send({
        error: "Database is not ready",
        code: "NOT_READY",
        requestId: _request.id,
      });
    }
    const status = realtime.status();
    // Redis is optional: a degraded/disconnected optional Redis must
    // not take the one-instance demo out of rotation, so readiness
    // stays green and reports the mode. Only a deployment that opted
    // into REDIS_REQUIRED drains when Redis drops mid-run.
    if (config.redisRequired && status.redis !== "connected")
      return reply.code(503).send({
        error: "Realtime Redis is not connected",
        code: "NOT_READY",
        requestId: _request.id,
        realtime: status,
      });
    return { status: "ready", realtime: status };
  });

  registerAuthRoutes(app, config);
  registerBoardRoutes(app, realtime);
  registerArchiveRoutes(app, realtime);
  registerColumnRoutes(app, realtime);
  registerCardRoutes(app, realtime);
  registerCommentRoutes(app, realtime);
  registerChecklistRoutes(app, realtime);
  registerAutomationRoutes(app, realtime);
  registerInviteRoutes(app, config, realtime);
  registerMemberRoutes(app, realtime);
  registerCollaborationRoutes(app, realtime);
  registerLiveRoutes(app, config, realtime);

  return app;
}
