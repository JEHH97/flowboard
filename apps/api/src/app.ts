import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import jwt from "@fastify/jwt";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import { sql } from "drizzle-orm";
import {
  isAllowedOrigin,
  loadConfig,
  type ApiConfig,
} from "./platform/config.js";
import { db } from "./platform/db/index.js";
import { ApiError, errorHandler, notFoundHandler } from "./platform/errors.js";
import { loggerOptions } from "./platform/logging.js";
import { registerArchiveRoutes } from "./modules/archive/routes.js";
import { registerAutomationRoutes } from "./modules/automations/routes.js";
import { registerAuthRoutes } from "./modules/auth/routes.js";
import { registerBoardRoutes } from "./modules/boards/routes.js";
import { registerCardRoutes } from "./modules/cards/routes.js";
import { registerChecklistRoutes } from "./modules/checklists/routes.js";
import { registerCommentRoutes } from "./modules/comments/routes.js";
import { registerColumnRoutes } from "./modules/columns/routes.js";
import { registerInviteRoutes } from "./modules/members/invite-routes.js";
import { registerLiveRoutes } from "./platform/realtime/routes.js";
import { registerMemberRoutes } from "./modules/members/routes.js";
import { registerCollaborationRoutes } from "./modules/notifications/routes.js";
import { recordRequest, renderMetrics } from "./platform/metrics.js";
import { jobs } from "./platform/db/schema.js";
import { registerApiPublicRoutes } from "./modules/api-public/routes.js";
import { registerPortabilityRoutes } from "./modules/portability/routes.js";
import { registerRichCardRoutes } from "./modules/rich-cards/routes.js";
import { registerSearchRoutes } from "./modules/search/routes.js";
import { registerTemplateRoutes } from "./modules/templates/routes.js";
import { RealtimeHub } from "./platform/realtime/hub.js";
import { requestClientIp } from "./platform/client-ip.js";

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
    // Never trust forwarding headers from arbitrary peers: only a
    // loopback/private hop (the web tier, or the operator's reverse
    // proxy when TRUST_PROXY=true) may speak for the client. Rate
    // limits key on requestClientIp, which applies the same rule.
    trustProxy: config.trustProxy
      ? ["loopback", "linklocal", "uniquelocal"]
      : false,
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
    recordRequest(reply.statusCode, reply.elapsedTime);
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
    "templateId",
    "linkId",
    "tokenId",
    "webhookId",
    "buttonId",
    "fieldId",
    "attachmentId",
    "dependsOnCardId",
    "groupId",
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
    if (origin && !isAllowedOrigin(config, origin))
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
    origin: (origin, callback) =>
      callback(null, !origin || isAllowedOrigin(config, origin)),
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"],
  });
  await app.register(jwt, {
    secret: config.jwtSecret,
    cookie: { cookieName: "access_token", signed: false },
    // Pin HS256 on both sides: never accept alg confusion (none/RS256
    // with the HMAC secret as a public key) from a crafted token.
    sign: { expiresIn: "15m", algorithm: "HS256" },
    verify: { algorithms: ["HS256"] },
  });
  // Generous global ceiling: a realtime board legitimately makes several
  // requests per remote event and per client, and demo visitors may share
  // an IP. Credential endpoints keep their own strict limit (10/5min).
  await app.register(rateLimit, {
    max: config.rateLimitMax,
    timeWindow: "1 minute",
    keyGenerator: (request) => requestClientIp(request, config),
  });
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
  if (config.metricsEnabled)
    app.get("/metrics", async (_request, reply) => {
      const [jobRow] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(jobs)
        .where(sql`${jobs.status} in ('pending','running','failed')`);
      reply.header("content-type", "text/plain; version=0.0.4");
      return renderMetrics({
        realtime_sockets: realtime.socketCount(),
        jobs_active: jobRow?.count ?? 0,
      });
    });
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
  registerBoardRoutes(app, config, realtime);
  registerArchiveRoutes(app, realtime);
  registerColumnRoutes(app, config, realtime);
  registerCardRoutes(app, config, realtime);
  registerCommentRoutes(app, realtime);
  registerChecklistRoutes(app, realtime);
  registerAutomationRoutes(app, realtime);
  registerInviteRoutes(app, config, realtime);
  registerMemberRoutes(app, realtime);
  registerCollaborationRoutes(app, realtime);
  registerTemplateRoutes(app);
  registerSearchRoutes(app);
  registerPortabilityRoutes(app, config);
  registerRichCardRoutes(app, config, realtime);
  registerApiPublicRoutes(app, config, realtime);
  registerLiveRoutes(app, config, realtime);
  (app as unknown as { realtime: RealtimeHub }).realtime = realtime;

  return app;
}
