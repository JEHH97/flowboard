import net from "node:net";
import type { FastifyRequest } from "fastify";
import type { ApiConfig } from "./config.js";

/**
 * Real client IP for rate limiting, across the bundled proxy chain:
 *
 *   browser -> web tier (server.mjs) -> Next /api proxy -> API
 *
 * server.mjs is the only hop that sees the browser socket, so it
 * overwrites `x-flowboard-client-ip` with the socket address (or,
 * when the operator puts a trusted reverse proxy in front of the web
 * tier and sets TRUST_PROXY=true there, with the last
 * X-Forwarded-For entry that proxy appended). The Next proxy
 * forwards that one internal header and drops every client-supplied
 * forwarding header. The API only honours the internal header when
 * the immediate peer is loopback/private — i.e. the web tier on the
 * container network or the same host — so a client that reaches the
 * API directly cannot spoof it from a public address, and a spoofed
 * X-Forwarded-For is never used unless the operator explicitly set
 * TRUST_PROXY=true for a reverse proxy that fronts the API itself
 * (then only the last entry, the one that proxy appended, counts).
 * The API port must still never be published to untrusted networks:
 * a peer inside the private network is trusted by construction.
 */
export const CLIENT_IP_HEADER = "x-flowboard-client-ip";

export function normalizeIp(value: string | undefined): string | null {
  if (!value) return null;
  let ip = value.trim().toLowerCase();
  if (ip.startsWith("::ffff:") && net.isIPv4(ip.slice(7))) ip = ip.slice(7);
  ip = ip.split("%")[0] ?? "";
  return net.isIP(ip) ? ip : null;
}

/** Loopback, RFC1918, CGNAT, link-local and IPv6 ULA/link-local. */
export function isPrivateOrLoopbackIp(value: string | null): boolean {
  if (!value) return false;
  if (net.isIPv6(value)) {
    return (
      value === "::1" ||
      value.startsWith("fe8") ||
      value.startsWith("fe9") ||
      value.startsWith("fea") ||
      value.startsWith("feb") ||
      value.startsWith("fc") ||
      value.startsWith("fd")
    );
  }
  const parts = value.split(".").map(Number);
  const [a, b] = parts;
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && (b ?? 0) >= 16 && (b ?? 0) <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && (b ?? 0) >= 64 && (b ?? 0) <= 127) ||
    (a === 169 && b === 254)
  );
}

export function requestClientIp(
  request: FastifyRequest,
  config: Pick<ApiConfig, "trustProxy">,
): string {
  const peer =
    normalizeIp(request.socket?.remoteAddress) ??
    normalizeIp(request.ip) ??
    "unknown";
  if (!isPrivateOrLoopbackIp(peer)) return peer;
  const internal = normalizeIp(
    request.headers[CLIENT_IP_HEADER] as string | undefined,
  );
  if (internal) return internal;
  if (config.trustProxy) {
    const forwarded = request.headers["x-forwarded-for"];
    const entries = (Array.isArray(forwarded) ? forwarded.join(",") : forwarded)
      ?.split(",")
      .map((entry) => normalizeIp(entry))
      .filter((entry): entry is string => entry !== null);
    // Only the entry the trusted proxy appended (the last one) is
    // believed; anything before it may be client-spoofed.
    if (entries?.length) return entries[entries.length - 1] as string;
  }
  return peer;
}
