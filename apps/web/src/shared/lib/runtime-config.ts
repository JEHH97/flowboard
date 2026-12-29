export type RuntimeEnvironment = Record<string, string | undefined>;

const hopByHopHeaders = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
];

/**
 * Operator override for the realtime endpoint, or null to derive it
 * from the page host in the browser. Deriving is what makes a local
 * stack work from any LAN/Tailscale address: the API always sits on
 * the same host as the page, port 4000, instead of a baked-in
 * localhost that only resolves on the hosting machine.
 */
export function getWebSocketBaseUrl(
  environment: RuntimeEnvironment = process.env,
): string | null {
  const override = environment.WS_PUBLIC_URL ?? environment.NEXT_PUBLIC_API_URL;
  return override ? override.replace(/\/$/, "") : null;
}

function isLocalNetworkHost(hostname: string): boolean {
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
 * Realtime base URL for this page: the operator override when set,
 * else same host as the page — port 4000 on local-network hosts
 * (where web :3001 and API :4000 are sibling published ports), and
 * the page origin itself on public hosts (reverse-proxied deploys).
 */
export function resolveWebSocketBaseUrl(
  override: string | null | undefined,
  pageUrl: string,
): string {
  if (override) return override.replace(/\/$/, "");
  const page = new URL(pageUrl);
  if (isLocalNetworkHost(page.hostname))
    return `${page.protocol}//${page.hostname}:4000`;
  return page.origin;
}

export function getApiProxyUrl(requestUrl: string, apiOrigin: string) {
  const request = new URL(requestUrl);
  const origin = new URL(apiOrigin);
  if (origin.protocol !== "http:" && origin.protocol !== "https:")
    throw new Error("API_ORIGIN must use HTTP or HTTPS");
  if (origin.username || origin.password)
    throw new Error("API_ORIGIN must not include credentials");
  const apiPath =
    request.pathname.replace(/^\/api(?=\/|$)/, "").replace(/^\/+/, "/") || "/";
  const target = new URL(`${apiPath}${request.search}`, origin.origin);
  // Same-origin assertion: a path like /api//evil.example/x must
  // never turn the proxy into an open relay to another host.
  if (target.origin !== origin.origin)
    throw new Error("API proxy target escaped the API origin");
  return target.toString();
}

export async function proxyApiRequest(
  request: Request,
  fetcher: typeof fetch = fetch,
  environment: RuntimeEnvironment = process.env,
) {
  const apiOrigin = environment.API_ORIGIN;
  if (!apiOrigin)
    return Response.json(
      { error: "API_ORIGIN is not configured" },
      { status: 503 },
    );

  let target: string;
  try {
    target = getApiProxyUrl(request.url, apiOrigin);
  } catch {
    return Response.json({ error: "API_ORIGIN is invalid" }, { status: 503 });
  }

  const headers = new Headers(request.headers);
  for (const header of hopByHopHeaders) headers.delete(header);
  // Never forward client-supplied forwarding headers: with
  // TRUST_PROXY on, the API keys rate limits on X-Forwarded-For, so
  // a spoofed value would let a client rotate identities at will.
  // The web tier has no socket address to overwrite it with, so the
  // headers are dropped and the API sees the web tier as the peer.
  for (const header of [
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-proto",
    "x-forwarded-port",
    "forwarded",
  ])
    headers.delete(header);
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const upstream = await fetcher(target, {
    method: request.method,
    headers,
    ...(hasBody ? { body: await request.arrayBuffer() } : {}),
    redirect: "manual",
    signal: request.signal,
  });
  const responseHeaders = new Headers();
  upstream.headers.forEach((value, name) => {
    if (name.toLowerCase() !== "set-cookie")
      responseHeaders.append(name, value);
  });
  for (const cookie of upstream.headers.getSetCookie())
    responseHeaders.append("set-cookie", cookie);
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}
