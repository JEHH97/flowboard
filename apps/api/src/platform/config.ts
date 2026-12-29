import { loadSmtpCaSync } from "./mail/ca.js";

export interface ApiConfig {
  nodeEnv: string;
  isProduction: boolean;
  port: number;
  databaseUrl: string | undefined;
  jwtSecret: string;
  refreshTokenSecret: string;
  webOrigins: string[];
  /**
   * Local-network mode: also accept browser origins on private /
   * loopback / Tailscale addresses (same port as a WEB_ORIGIN entry),
   * so a phone on the LAN or tailnet can use a locally hosted stack
   * without editing WEB_ORIGIN per IP. On in development, and in
   * production only with ALLOW_LOCAL_ORIGINS=true (the bundled local
   * docker-compose sets it; an internet deployment must not).
   */
  allowLocalOrigins: boolean;
  /**
   * Single public origin used to build links sent outside the browser
   * (invitation emails and the invite response). Resolved from
   * APP_PUBLIC_URL, falling back to the first WEB_ORIGIN entry. Never
   * derived from a request Host header, which an attacker can spoof.
   */
  appPublicUrl: string;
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
  metricsEnabled: boolean;
  /** Global per-IP request ceiling per minute (load tests raise it). */
  rateLimitMax: number;
  activityRetentionDays: number | null;
  eventLogRetentionHours: number;
  webhooksEnabled: boolean;
  attachmentsEnabled: boolean;
  attachmentMaxBytes: number;
  attachmentQuotaBytesPerBoard: number;
  uploadDir: string;
  smtpUrl: string | undefined;
  /**
   * Explicit opt-in to unencrypted SMTP (local relays only). Even then
   * credentials are refused: AUTH is only ever sent over TLS.
   */
  smtpAllowPlaintext: boolean;
  /**
   * Path to a PEM bundle with the operator's own SMTP CA
   * (SMTP_CA_FILE), trusted in addition to the system roots for
   * STARTTLS and smtps. Validated at startup; fail-closed.
   */
  smtpCaFile: string | undefined;
  mailFrom: string;
  demoMode: boolean;
  authEmailMode: "auto" | "off" | "required";
  /** Verification/reset mail is actually available on this instance. */
  authEmailEnabled: boolean;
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
 * Validates a single http(s) origin (scheme + host + optional port, no
 * credentials, path, query or fragment) and returns it normalized.
 */
function parseSingleOrigin(
  name: string,
  value: string,
  isProduction: boolean,
): string {
  if (/[\s,]/.test(value))
    throw new Error(`${name} must be a single origin, not a list: ${value}`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is not a valid URL: ${value}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new Error(`${name} must use http:// or https://: ${value}`);
  const loopback = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (isProduction && url.protocol !== "https:" && !loopback)
    throw new Error(`${name} must use https:// in production: ${value}`);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== "" && url.pathname !== "/")
  )
    throw new Error(
      `${name} must be a bare origin without credentials, path, query or fragment: ${value}`,
    );
  return url.origin;
}

function validateSmtpUrl(
  smtpUrl: string | undefined,
  smtpAllowPlaintext: boolean,
) {
  if (!smtpUrl) return;
  let url: URL;
  try {
    url = new URL(smtpUrl);
  } catch {
    throw new Error("SMTP_URL is not a valid URL");
  }
  if (url.protocol !== "smtp:" && url.protocol !== "smtps:")
    throw new Error("SMTP_URL must use the smtp:// or smtps:// scheme");
  if (!url.hostname) throw new Error("SMTP_URL must include a host");
  if (url.search || url.hash || (url.pathname !== "" && url.pathname !== "/"))
    throw new Error("SMTP_URL must not include a path, query or fragment");
  if (smtpAllowPlaintext && (url.username || url.password))
    throw new Error(
      "SMTP_ALLOW_PLAINTEXT=true cannot be combined with SMTP credentials; " +
        "credentials are only sent over TLS (use smtps:// or STARTTLS)",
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
  const allowLocalOrigins = !isProduction || env.ALLOW_LOCAL_ORIGINS === "true";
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

  // APP_PUBLIC_URL is the canonical origin for links that leave the
  // browser (invitation emails). It is optional: the first WEB_ORIGIN
  // entry is the fallback. Either way it is operator configuration,
  // never request input such as the Host header.
  const appPublicUrl = env.APP_PUBLIC_URL?.trim()
    ? parseSingleOrigin(
        "APP_PUBLIC_URL",
        env.APP_PUBLIC_URL.trim(),
        isProduction,
      )
    : // The WEB_ORIGIN fallback keeps its existing scheme rules (the
      // https-in-production requirement applies to APP_PUBLIC_URL).
      parseSingleOrigin(
        "WEB_ORIGIN",
        webOrigins[0] ?? "http://localhost:3000",
        false,
      );

  const smtpUrl = env.SMTP_URL?.trim() || undefined;
  const smtpAllowPlaintext = env.SMTP_ALLOW_PLAINTEXT === "true";
  validateSmtpUrl(smtpUrl, smtpAllowPlaintext);
  const smtpCaFile = env.SMTP_CA_FILE?.trim() || undefined;
  if (smtpCaFile) {
    if (!smtpUrl) throw new Error("SMTP_CA_FILE requires SMTP_URL to be set");
    if (smtpAllowPlaintext)
      throw new Error(
        "SMTP_CA_FILE cannot be combined with SMTP_ALLOW_PLAINTEXT=true; " +
          "a CA only applies to TLS (smtps:// or STARTTLS)",
      );
    // Fail startup on an unreadable/invalid bundle instead of
    // discovering it on the first send.
    loadSmtpCaSync(smtpCaFile);
  }

  const demoMode = env.DEMO_MODE === "true" || env.RUN_SEED === "true";
  const mailFrom = env.MAIL_FROM ?? "Flowboard <no-reply@localhost>";
  const authEmailModeValue =
    env.AUTH_EMAIL_MODE?.trim().toLowerCase() || "auto";
  if (!["auto", "off", "required"].includes(authEmailModeValue))
    throw new Error("AUTH_EMAIL_MODE must be auto, off or required");
  const authEmailMode = authEmailModeValue as ApiConfig["authEmailMode"];
  if (authEmailMode === "required" && demoMode)
    throw new Error(
      "AUTH_EMAIL_MODE=required cannot be combined with demo mode",
    );
  if (authEmailMode === "required" && !smtpUrl)
    throw new Error("AUTH_EMAIL_MODE=required requires SMTP_URL to be set");
  const authEmailEnabled =
    authEmailMode === "required" ||
    (authEmailMode === "auto" && Boolean(smtpUrl) && !demoMode);
  if (authEmailEnabled && isProduction) {
    if (!env.APP_PUBLIC_URL?.trim())
      throw new Error(
        "APP_PUBLIC_URL must be set explicitly when email verification is enabled in production (or set AUTH_EMAIL_MODE=off)",
      );
    const loopbackPublicUrl = ["localhost", "127.0.0.1", "::1"].includes(
      new URL(appPublicUrl).hostname,
    );
    const fromAddress = mailFrom.match(/<([^>]+)>/)?.[1] ?? mailFrom.trim();
    const domain = fromAddress.split("@")[1]?.toLowerCase();
    if (
      !loopbackPublicUrl &&
      (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(fromAddress) ||
        !domain ||
        domain === "localhost" ||
        domain.endsWith(".localhost"))
    )
      throw new Error(
        "MAIL_FROM must be a valid non-localhost address when email verification is enabled in production",
      );
  }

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
    allowLocalOrigins,
    appPublicUrl,
    logLevel: env.LOG_LEVEL ?? (isProduction ? "info" : "debug"),
    trustProxy: env.TRUST_PROXY === "true",
    redisUrl,
    redisRequired,
    metricsEnabled: env.METRICS_ENABLED === "true",
    rateLimitMax: Math.max(1, Number(env.RATE_LIMIT_MAX ?? 600) || 600),
    activityRetentionDays: env.ACTIVITY_RETENTION_DAYS
      ? Number(env.ACTIVITY_RETENTION_DAYS)
      : null,
    eventLogRetentionHours: Number(env.EVENT_LOG_RETENTION_HOURS ?? 24),
    webhooksEnabled: env.WEBHOOKS_ENABLED !== "false",
    attachmentsEnabled: env.ATTACHMENTS_ENABLED !== "false",
    attachmentMaxBytes: Number(env.ATTACHMENT_MAX_BYTES ?? 10_485_760),
    attachmentQuotaBytesPerBoard: Number(
      env.ATTACHMENT_QUOTA_BYTES_PER_BOARD ?? 104_857_600,
    ),
    uploadDir: env.UPLOAD_DIR ?? "/data/uploads",
    smtpUrl,
    smtpAllowPlaintext,
    smtpCaFile,
    mailFrom,
    demoMode,
    authEmailMode,
    authEmailEnabled,
  };
}

/** Loopback, RFC1918, CGNAT (Tailscale 100.64/10), mDNS and MagicDNS hosts. */
export function isLocalNetworkHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "::1") return true;
  if (host.endsWith(".local") || host.endsWith(".ts.net")) return true;
  const parts = host.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d+$/.test(part)))
    return false;
  const [a, b] = parts.map(Number);
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254)
  );
}

/**
 * Exact WEB_ORIGIN match always; in local-network mode also any
 * http(s) origin on a local-network host using a configured web port.
 * Public origins are never widened, so an internet site still cannot
 * drive cookie-authenticated mutations (CSRF) against a local stack.
 */
export function isAllowedOrigin(
  config: Pick<ApiConfig, "webOrigins" | "allowLocalOrigins">,
  origin: string | undefined,
): boolean {
  if (!origin) return false;
  if (config.webOrigins.includes(origin)) return true;
  if (!config.allowLocalOrigins) return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (!isLocalNetworkHost(url.hostname)) return false;
  const ports = new Set(
    config.webOrigins.map((entry) => {
      try {
        const parsed = new URL(entry);
        return parsed.port || (parsed.protocol === "https:" ? "443" : "80");
      } catch {
        return "";
      }
    }),
  );
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return ports.has(port);
}
