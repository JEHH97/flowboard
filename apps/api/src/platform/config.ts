export interface ApiConfig {
  nodeEnv: string;
  isProduction: boolean;
  port: number;
  databaseUrl: string | undefined;
  jwtSecret: string;
  refreshTokenSecret: string;
  webOrigins: string[];
  logLevel: string;
  trustProxy: boolean;
  /**
   * Optional Redis for multi-instance realtime (pub/sub + presence).
   * Unset means single-instance in-memory realtime, which is the
   * supported default for the one-instance demo deployment.
   */
  redisUrl: string | undefined;
  /** Fail startup instead of degrading when Redis is unreachable. */
  redisRequired: boolean;
}

const DEV_JWT_SECRET = "local-only-change-me-long-secret";
const WEAK_SECRET_MARKERS = [
  "change-me",
  "change_me",
  "local-only",
  "placeholder",
  "example",
  "your-secret",
  "supersecret",
];

function assertProductionSecret(name: string, value: string | undefined) {
  if (!value) throw new Error(`${name} must be set in production`);
  if (value.length < 32)
    throw new Error(`${name} must be at least 32 characters in production`);
  const lowered = value.toLowerCase();
  if (WEAK_SECRET_MARKERS.some((marker) => lowered.includes(marker)))
    throw new Error(
      `${name} looks like a placeholder; generate a real secret ` +
        "(for example: openssl rand -hex 32)",
    );
}

/**
 * Reads and validates API configuration. Development keeps convenient
 * defaults; production fails fast instead of silently signing tokens with a
 * known fallback secret.
 */
export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): ApiConfig {
  const nodeEnv = env.NODE_ENV ?? "development";
  const isProduction = nodeEnv === "production";
  const jwtSecret = env.JWT_SECRET ?? DEV_JWT_SECRET;
  const refreshTokenSecret =
    env.REFRESH_TOKEN_SECRET ?? env.JWT_SECRET ?? DEV_JWT_SECRET;
  const webOrigins = (env.WEB_ORIGIN ?? "http://localhost:3000")
    .split(",")
    .map((origin) => origin.trim().replace(/\/$/, ""))
    .filter(Boolean);

  if (isProduction) {
    if (!env.DATABASE_URL)
      throw new Error("DATABASE_URL must be set in production");
    assertProductionSecret("JWT_SECRET", env.JWT_SECRET);
    assertProductionSecret("REFRESH_TOKEN_SECRET", env.REFRESH_TOKEN_SECRET);
    if (jwtSecret === refreshTokenSecret)
      throw new Error(
        "JWT_SECRET and REFRESH_TOKEN_SECRET must be different in production",
      );
    if (!env.WEB_ORIGIN || webOrigins.length === 0)
      throw new Error("WEB_ORIGIN must be set in production");
    for (const origin of webOrigins) {
      const url = new URL(origin);
      if (url.protocol !== "http:" && url.protocol !== "https:")
        throw new Error(`WEB_ORIGIN entry is not an http(s) origin: ${origin}`);
    }
  }

  const redisUrl = env.REDIS_URL?.trim() || undefined;
  if (redisUrl) {
    let parsed: URL;
    try {
      parsed = new URL(redisUrl);
    } catch {
      throw new Error("REDIS_URL is not a valid URL");
    }
    if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:")
      throw new Error("REDIS_URL must use the redis:// or rediss:// scheme");
  }
  const redisRequired = env.REDIS_REQUIRED === "true";
  if (redisRequired && !redisUrl)
    throw new Error("REDIS_REQUIRED=true requires REDIS_URL to be set");

  const port = Number(env.PORT ?? 4000);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error(`PORT is not a valid port: ${env.PORT}`);

  return {
    nodeEnv,
    isProduction,
    port,
    databaseUrl: env.DATABASE_URL,
    jwtSecret,
    refreshTokenSecret,
    webOrigins,
    logLevel: env.LOG_LEVEL ?? (isProduction ? "info" : "debug"),
    trustProxy: env.TRUST_PROXY === "true",
    redisUrl,
    redisRequired,
  };
}
