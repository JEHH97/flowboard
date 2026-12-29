import pino, { type Logger, type LoggerOptions } from "pino";
import type { ApiConfig } from "./config.js";

/**
 * Invite tokens travel in the URL path (/invite/<token>,
 * /invites/<token>/accept) and socket tickets in the query string
 * (?ticket=…). Header redaction alone left both in the request log,
 * where anyone with log access could replay them. Mask them in the
 * req serializer; the route shape stays visible for debugging.
 */
export function maskSensitiveUrl(url: string): string {
  return url
    .replace(/(\/invites?\/)[^/?#]+/g, "$1[redacted]")
    .replace(/([?&](?:ticket|token)=)[^&#]*/g, "$1[redacted]");
}

/**
 * Structured JSON logs in production (collected by the container runtime).
 * Pretty output is only for explicit local development, where pino-pretty is
 * installed as a dev dependency.
 */
export function loggerOptions(config: ApiConfig): LoggerOptions {
  return {
    level: config.logLevel,
    redact: {
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        'res.headers["set-cookie"]',
      ],
      censor: "[redacted]",
    },
    serializers: {
      // Same shape as Fastify's default req serializer, with the
      // URL masked (see maskSensitiveUrl).
      req(request: {
        method: string;
        url: string;
        headers: Record<string, string | string[] | undefined>;
        httpVersion?: string;
        socket?: { remoteAddress?: string; remotePort?: number };
        raw?: {
          method?: string;
          url?: string;
          headers: Record<string, string | string[] | undefined>;
          httpVersion?: string;
          socket?: { remoteAddress?: string; remotePort?: number };
        };
      }) {
        // Fastify hands the serializer its request wrapper; the raw
        // Node request carries method/url/headers/socket.
        const raw = request.raw ?? request;
        return {
          method: raw.method ?? request.method,
          url: maskSensitiveUrl(raw.url ?? request.url),
          version: raw.httpVersion,
          host: raw.headers.host,
          remoteAddress: raw.socket?.remoteAddress,
          remotePort: raw.socket?.remotePort,
        };
      },
    },
    ...(config.nodeEnv === "development"
      ? {
          transport: {
            target: "pino-pretty",
            options: { colorize: true, translateTime: "HH:MM:ss" },
          },
        }
      : {}),
  };
}

export function createLogger(config: ApiConfig): Logger {
  return pino(loggerOptions(config));
}
