import pino, { type Logger, type LoggerOptions } from "pino";
import type { ApiConfig } from "./config.js";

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
