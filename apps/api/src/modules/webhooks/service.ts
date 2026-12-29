import { createHmac, randomUUID } from "node:crypto";
import type { LookupAddress, LookupOptions } from "node:dns";
import dns from "node:dns/promises";
import https from "node:https";
import net from "node:net";
import { eq } from "drizzle-orm";
import { db, type Executor } from "../../platform/db/index.js";
import { webhooks } from "../../platform/db/schema.js";
import { enqueueJob } from "../../platform/jobs.js";

export interface WebhookAddress {
  address: string;
  family: 4 | 6;
}

/** Resolver seam: production uses the system resolver exactly once. */
export type WebhookResolver = (
  hostname: string,
) => Promise<readonly WebhookAddress[]>;

const systemResolver: WebhookResolver = async (hostname) => {
  const entries = await dns.lookup(hostname, { all: true, verbatim: true });
  return entries.map((entry) => ({
    address: entry.address,
    family: entry.family as 4 | 6,
  }));
};

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

function inIpv4Range(
  ip: number,
  baseOctets: readonly number[],
  prefix: number,
): boolean {
  const baseValue = baseOctets.reduce((value, octet) => value * 256 + octet, 0);
  const block = 2 ** (32 - prefix);
  return Math.floor(ip / block) === Math.floor(baseValue / block);
}

/**
 * True for every IPv4 range that is not globally routable unicast:
 * loopback, RFC1918, CGNAT, link-local (incl. the cloud metadata
 * metadata address), documentation/benchmarking ranges,
 * multicast and reserved space.
 */
function isNonPublicIpv4(ip: string): boolean {
  const value = ipv4ToInt(ip);
  if (value === null) return true;
  const ranges: Array<[readonly number[], number]> = [
    [[0, 0, 0, 0], 8],
    [[10, 0, 0, 0], 8],
    [[100, 64, 0, 0], 10],
    [[127, 0, 0, 0], 8],
    [[169, 254, 0, 0], 16],
    [[172, 16, 0, 0], 12],
    [[192, 0, 0, 0], 24],
    [[192, 0, 2, 0], 24],
    [[192, 88, 99, 0], 24],
    [[192, 168, 0, 0], 16],
    [[198, 18, 0, 0], 15],
    [[198, 51, 100, 0], 24],
    [[203, 0, 113, 0], 24],
    [[224, 0, 0, 0], 4],
    [[240, 0, 0, 0], 4],
  ];
  return ranges.some(([base, prefix]) => inIpv4Range(value, base, prefix));
}

function ipv6ToBytes(ip: string): number[] | null {
  let rest = ip.toLowerCase().split("%")[0] ?? "";
  // An embedded IPv4 tail (::ffff:192.0.2.1) becomes two hextets.
  const lastColon = rest.lastIndexOf(":");
  const tail = lastColon >= 0 ? rest.slice(lastColon + 1) : "";
  if (tail.includes(".")) {
    const value = ipv4ToInt(tail);
    if (value === null) return null;
    const hi = Math.floor(value / 65536).toString(16);
    const lo = (value % 65536).toString(16);
    rest = `${rest.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = rest.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string): number[] | null => {
    if (part === "") return [];
    const groups: number[] = [];
    for (const group of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      groups.push(parseInt(group, 16));
    }
    return groups;
  };
  const head = parse(halves[0] ?? "");
  const tailGroups = halves.length === 2 ? parse(halves[1] ?? "") : [];
  if (head === null || tailGroups === null) return null;
  let groups: number[];
  if (halves.length === 2) {
    const missing = 8 - head.length - tailGroups.length;
    if (missing < 1) return null;
    groups = [...head, ...Array<number>(missing).fill(0), ...tailGroups];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  return groups.flatMap((group) => [group >> 8, group & 0xff]);
}

/**
 * True for every IPv6 address that is not global unicast, plus the
 * special-purpose ranges inside 2000::/3 that embed or tunnel to
 * another address (Teredo, 6to4, NAT64, documentation, benchmarking,
 * ORCHID, SRv6 SIDs, IPv4-mapped/compatible forms).
 */
function isNonPublicIpv6(ip: string): boolean {
  const bytes = ipv6ToBytes(ip);
  if (bytes === null) return true;
  const b = (index: number) => bytes[index] ?? 0;
  // Only 2000::/3 is global unicast; this rejects ::1, ::, fc00::/7,
  // fe80::/10, ff00::/8, 100::/64, 64:ff9b::/96 and mapped forms.
  if ((b(0) & 0xe0) !== 0x20) return true;
  // 2001::/23 IETF special-purpose (Teredo, benchmarking, AMT,
  // AS112, ORCHIDv2, ...), 2001:db8::/32 documentation,
  // 2002::/16 6to4, 5f00::/16 SRv6 SIDs (already outside 2000::/3
  // check above for 5f00, kept explicit for clarity).
  if (b(0) === 0x20 && b(1) === 0x01 && (b(2) & 0xfe) === 0x00) return true;
  if (b(0) === 0x20 && b(1) === 0x01 && b(2) === 0x0d && b(3) === 0xb8)
    return true;
  if (b(0) === 0x20 && b(1) === 0x02) return true;
  return false;
}

export function isNonPublicWebhookAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return isNonPublicIpv4(ip);
  if (net.isIPv6(ip)) return isNonPublicIpv6(ip);
  return true;
}

/**
 * The one and only webhook-URL rejection. Distinguishing "does not
 * resolve" from "resolves to a private address" from "bad scheme"
 * would turn webhook creation into a DNS/internal-network oracle,
 * so every failure — including resolver errors — answers this.
 */
export const WEBHOOK_URL_NOT_ALLOWED = "Webhook URL is not allowed";

export interface PinnedWebhookTarget {
  url: URL;
  /** Validated addresses the connection is pinned to. */
  addresses: WebhookAddress[];
}

/**
 * Validates a webhook URL and resolves its host exactly once,
 * returning the addresses delivery must connect to. Every resolved
 * address must be public: if DNS returns a mix, the whole target is
 * rejected rather than letting connection racing pick the private
 * one. Delivery then pins the socket to these addresses (see
 * postPinnedWebhook), so a second, attacker-controlled resolution
 * (DNS rebinding / TOCTOU) can never redirect the connection.
 */
export async function resolvePublicWebhookUrl(
  raw: string,
  resolver: WebhookResolver = systemResolver,
): Promise<PinnedWebhookTarget> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(WEBHOOK_URL_NOT_ALLOWED);
  }
  if (url.protocol !== "https:") throw new Error(WEBHOOK_URL_NOT_ALLOWED);
  if (url.username || url.password) throw new Error(WEBHOOK_URL_NOT_ALLOWED);
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) throw new Error(WEBHOOK_URL_NOT_ALLOWED);
  if (net.isIP(host)) {
    if (isNonPublicWebhookAddress(host))
      throw new Error(WEBHOOK_URL_NOT_ALLOWED);
    return {
      url,
      addresses: [{ address: host, family: net.isIPv6(host) ? 6 : 4 }],
    };
  }
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa") ||
    !host.includes(".") ||
    host
      .split(".")
      .some((label) => !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label))
  )
    throw new Error(WEBHOOK_URL_NOT_ALLOWED);
  let resolved: readonly WebhookAddress[];
  try {
    resolved = await resolver(host);
  } catch {
    throw new Error(WEBHOOK_URL_NOT_ALLOWED);
  }
  if (!resolved.length) throw new Error(WEBHOOK_URL_NOT_ALLOWED);
  const seen = new Set<string>();
  const addresses: WebhookAddress[] = [];
  for (const entry of resolved) {
    const family = net.isIP(entry.address);
    if (
      family === 0 ||
      family !== entry.family ||
      isNonPublicWebhookAddress(entry.address)
    )
      throw new Error(WEBHOOK_URL_NOT_ALLOWED);
    if (!seen.has(entry.address)) {
      seen.add(entry.address);
      addresses.push({ address: entry.address, family: family as 4 | 6 });
    }
  }
  // Bound connection racing to a handful of validated addresses.
  return { url, addresses: addresses.slice(0, 8) };
}

export async function assertPublicWebhookUrl(
  raw: string,
  resolver?: WebhookResolver,
): Promise<URL> {
  return (await resolvePublicWebhookUrl(raw, resolver)).url;
}

/**
 * A net lookup function that only ever returns the pre-validated
 * addresses. The HTTP stack calls this instead of resolving again,
 * which is what closes the rebinding window between validation and
 * connect. Exported for tests.
 */
export function pinnedLookup(addresses: readonly WebhookAddress[]) {
  return (
    _hostname: string,
    options: LookupOptions,
    callback: (
      error: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number,
    ) => void,
  ): void => {
    const wanted = options.family;
    const matches = addresses.filter(
      (entry) => !wanted || entry.family === wanted,
    );
    if (!matches.length) {
      const error = new Error(
        "No validated webhook address for the requested family",
      ) as NodeJS.ErrnoException;
      error.code = "ENOTFOUND";
      callback(error, "");
      return;
    }
    if (options.all) {
      callback(
        null,
        matches.map((entry) => ({
          address: entry.address,
          family: entry.family,
        })),
      );
      return;
    }
    const first = matches[0] as WebhookAddress;
    callback(null, first.address, first.family);
  };
}

const MAX_RESPONSE_BYTES = 64 * 1024;

/**
 * POSTs to a pinned target. The socket connects to a validated IP
 * via the controlled lookup, while TLS SNI, certificate verification
 * (always on, TLS 1.2 floor) and the Host header use the original
 * hostname. Redirects are never followed: a 3xx is returned as the
 * delivery status and treated as a failure by the caller, so a
 * redirect can never bounce the request to a private address.
 * `ca` exists for tests with a local CA; production delivery never
 * sets it and uses the system roots.
 */
export function postPinnedWebhook(
  target: PinnedWebhookTarget,
  body: string,
  headers: Record<string, string>,
  options: { timeoutMs?: number; ca?: string | Buffer } = {},
): Promise<{ status: number }> {
  const { url, addresses } = target;
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  const timeoutMs = options.timeoutMs ?? 5_000;
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      action();
    };
    const request = https.request(
      {
        protocol: "https:",
        hostname,
        port: url.port ? Number(url.port) : 443,
        path: `${url.pathname}${url.search}`,
        method: "POST",
        agent: false,
        lookup: pinnedLookup(addresses),
        servername: net.isIP(hostname) ? undefined : hostname,
        rejectUnauthorized: true,
        minVersion: "TLSv1.2",
        ca: options.ca,
        timeout: timeoutMs,
        headers: {
          ...headers,
          host: url.host,
          "content-length": Buffer.byteLength(body),
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        let received = 0;
        response.on("data", (chunk: Buffer) => {
          received += chunk.length;
          if (received > MAX_RESPONSE_BYTES) {
            // Status is what delivery records; never buffer or wait
            // for an unbounded body.
            response.destroy();
            settle(() => resolve({ status }));
          }
        });
        response.on("end", () => settle(() => resolve({ status })));
        response.on("error", (error) => settle(() => reject(error)));
      },
    );
    const deadline = setTimeout(() => {
      request.destroy(new Error("Webhook delivery timed out"));
    }, timeoutMs);
    deadline.unref();
    request.on("timeout", () => {
      request.destroy(new Error("Webhook delivery timed out"));
    });
    request.on("error", (error) => settle(() => reject(error)));
    request.end(body);
  });
}

/** Enqueue deliveries in the caller's transaction (outbox). */
export async function enqueueWebhookDeliveries(
  executor: Executor,
  boardId: string,
  eventType: string,
  payload: Record<string, unknown>,
) {
  if (process.env.WEBHOOKS_ENABLED === "false") return;
  const hooks = await executor
    .select()
    .from(webhooks)
    .where(eq(webhooks.boardId, boardId));
  for (const hook of hooks) {
    if (!hook.enabled) continue;
    if (!hook.events.includes("*") && !hook.events.includes(eventType))
      continue;
    await enqueueJob(executor, "webhook.deliver", {
      webhookId: hook.id,
      eventType,
      payload,
    });
  }
}

/**
 * Delivery signature: HMAC-SHA256 over `timestamp.body`, so a
 * captured delivery cannot be replayed later. Receivers verify
 * `x-flowboard-signature` against the raw body and the
 * `x-flowboard-timestamp` header (rejecting timestamps more than
 * five minutes old) and dedupe on `x-flowboard-delivery`.
 */
export function signWebhookPayload(
  secret: string,
  timestamp: string,
  body: string,
): string {
  return createHmac("sha256", secret)
    .update(`${timestamp}.${body}`)
    .digest("hex");
}

export async function deliverWebhook(payload: Record<string, unknown>) {
  const webhookId = String(payload.webhookId ?? "");
  const [hook] = await db
    .select()
    .from(webhooks)
    .where(eq(webhooks.id, webhookId))
    .limit(1);
  if (!hook || !hook.enabled) return;
  // Resolve + validate once, then connect only to those addresses.
  const target = await resolvePublicWebhookUrl(hook.url);
  const body = JSON.stringify({
    event: payload.eventType,
    boardId: hook.boardId,
    data: payload.payload,
    sentAt: new Date().toISOString(),
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const deliveryId = randomUUID();
  const signature = signWebhookPayload(hook.secret, timestamp, body);
  try {
    const { status } = await postPinnedWebhook(target, body, {
      "content-type": "application/json",
      "x-flowboard-event": String(payload.eventType ?? ""),
      "x-flowboard-signature": `sha256=${signature}`,
      "x-flowboard-timestamp": timestamp,
      "x-flowboard-delivery": deliveryId,
    });
    const ok = status >= 200 && status < 300;
    await db
      .update(webhooks)
      .set({
        lastStatus: status,
        lastError: ok ? null : `HTTP ${status}`,
        updatedAt: new Date(),
      })
      .where(eq(webhooks.id, hook.id));
    if (!ok) throw new Error(`Webhook returned HTTP ${status}`);
  } catch (error) {
    await db
      .update(webhooks)
      .set({
        lastError: error instanceof Error ? error.message : String(error),
        updatedAt: new Date(),
      })
      .where(eq(webhooks.id, hook.id))
      .catch(() => undefined);
    throw error;
  }
}
