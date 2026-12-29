/* global URL, setTimeout, clearTimeout */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { connect as netConnect } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Production web server: a thin same-origin proxy in front of the
 * Next standalone server.
 *
 * Browsers open the board socket against the page origin
 * (/boards/:id/live) and this server forwards the upgrade to the
 * API. That is what lets a phone on the LAN use realtime when only
 * the web port (:3001) is reachable: no second published port, no
 * firewall hole for the API, and no baked-in host. Only the live
 * path is proxied to the operator-configured API_ORIGIN; the API
 * still validates origin, ticket and membership. Everything else
 * goes to Next on a loopback-only internal port.
 */
const dir = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 3000);
const hostname = process.env.HOSTNAME ?? "0.0.0.0";
const internalPort = Number(
  process.env.WEB_INTERNAL_PORT ?? (port === 3002 ? 3003 : 3002),
);
const LIVE_PATH = /^\/boards\/[^/]+\/live$/;
const isProduction = process.env.NODE_ENV === "production";
// Only when a trusted reverse proxy fronts this tier: its appended
// X-Forwarded-For entry (the last one) is the real client. Without
// it, forwarding headers from the client are ignored entirely.
const trustProxy = process.env.TRUST_PROXY === "true";

function normalizeIp(value) {
  if (!value) return null;
  let ip = String(value).trim().toLowerCase();
  if (ip.startsWith("::ffff:") && ip.slice(7).includes(".")) ip = ip.slice(7);
  ip = ip.split("%")[0];
  return /^[0-9.]+$/.test(ip) || ip.includes(":") ? ip : null;
}

/** The client address this tier vouches for to Next and the API. */
function clientIp(request) {
  if (trustProxy) {
    const entries = String(request.headers["x-forwarded-for"] ?? "")
      .split(",")
      .map(normalizeIp)
      .filter(Boolean);
    if (entries.length) return entries[entries.length - 1];
  }
  return normalizeIp(request.socket.remoteAddress) ?? "unknown";
}

const standaloneServer = join(dir, "server.js");
const nextBin = join(
  dir,
  "..",
  "..",
  "node_modules",
  "next",
  "dist",
  "bin",
  "next",
);
const child = existsSync(standaloneServer)
  ? spawn(process.execPath, [standaloneServer], {
      env: {
        ...process.env,
        PORT: String(internalPort),
        HOSTNAME: "127.0.0.1",
      },
      stdio: "inherit",
    })
  : spawn(
      process.execPath,
      [nextBin, "start", "-H", "127.0.0.1", "-p", String(internalPort)],
      { cwd: dir, env: process.env, stdio: "inherit" },
    );
child.on("exit", (code) => process.exit(code ?? 1));
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, () => child.kill(signal));

function proxyUpgrade(request, socket, head, target) {
  const upstream =
    target.protocol === "https:"
      ? tlsConnect(target.port, target.hostname, {
          servername: target.hostname,
        })
      : netConnect(target.port, target.hostname);
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
  // Bound connection establishment: a black-holed upstream must not
  // pin the client socket (and its file descriptor) forever.
  const connectDeadline = setTimeout(() => {
    upstream.destroy();
    socket.destroy();
  }, 5000);
  connectDeadline.unref();
  upstream.on("connect", () => {
    clearTimeout(connectDeadline);
    const lines = [`${request.method} ${request.url} HTTP/1.1`];
    for (let i = 0; i < request.rawHeaders.length; i += 2) {
      const name = request.rawHeaders[i];
      // Client-supplied forwarding headers are dropped, mirroring
      // the HTTP /api proxy: the API must never trust a spoofed
      // X-Forwarded-For for rate limiting.
      if (/^(x-forwarded-|forwarded$|x-flowboard-client-ip$)/i.test(name))
        continue;
      lines.push(`${name}: ${request.rawHeaders[i + 1]}`);
    }
    lines.push(`x-flowboard-client-ip: ${clientIp(request)}`);
    lines.push(`x-forwarded-for: ${clientIp(request)}`);
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
}

function liveTarget() {
  let apiOrigin;
  try {
    apiOrigin = new URL(process.env.API_ORIGIN ?? "");
  } catch {
    return null;
  }
  if (apiOrigin.protocol !== "http:" && apiOrigin.protocol !== "https:")
    return null;
  return {
    protocol: apiOrigin.protocol,
    hostname: apiOrigin.hostname,
    port: Number(
      apiOrigin.port || (apiOrigin.protocol === "https:" ? 443 : 80),
    ),
  };
}

const server = createServer((request, response) => {
  const headers = { ...request.headers };
  for (const name of Object.keys(headers))
    if (/^(x-forwarded-|forwarded$|x-flowboard-client-ip$)/i.test(name))
      delete headers[name];
  // Overwritten, never merged: this tier is the only hop that saw
  // the browser socket, so it alone vouches for the client address
  // the API rate-limits on.
  headers["x-flowboard-client-ip"] = clientIp(request);
  headers["x-forwarded-for"] = clientIp(request);
  const upstream = httpRequest(
    {
      host: "127.0.0.1",
      port: internalPort,
      method: request.method,
      path: request.url,
      headers,
      // Establishment/response-head deadline; cleared once the
      // upstream answers so long downloads are never cut.
      timeout: 10000,
    },
    (upstreamResponse) => {
      upstream.setTimeout(0);
      response.writeHead(
        upstreamResponse.statusCode ?? 502,
        upstreamResponse.headers,
      );
      upstreamResponse.pipe(response);
    },
  );
  upstream.on("timeout", () => upstream.destroy());
  upstream.on("error", () => {
    if (!response.headersSent) response.writeHead(502);
    response.end("Bad gateway");
  });
  request.pipe(upstream);
});
server.on("upgrade", (request, socket, head) => {
  let pathname = "";
  try {
    pathname = new URL(request.url ?? "", "http://localhost").pathname;
  } catch {
    socket.destroy();
    return;
  }
  if (LIVE_PATH.test(pathname)) {
    const target = liveTarget();
    if (!target) socket.destroy();
    else proxyUpgrade(request, socket, head, target);
  } else if (isProduction) {
    // The only upgrade a deployed stack serves is the board live
    // socket; anything else (HMR probes, scanners) is dropped
    // instead of relayed to Next.
    socket.destroy();
  } else {
    proxyUpgrade(request, socket, head, {
      protocol: "http:",
      hostname: "127.0.0.1",
      port: internalPort,
    });
  }
});

// Listen only once Next accepts connections, so health checks and
// the first phone request never race a half-started child.
const deadline = Date.now() + 60000;
(function waitForChild() {
  const probe = netConnect(internalPort, "127.0.0.1");
  probe.on("connect", () => {
    probe.destroy();
    server.listen(port, hostname, () => {
      console.log(`Flowboard web ready on http://${hostname}:${port}`);
    });
  });
  probe.on("error", () => {
    probe.destroy();
    if (Date.now() > deadline) process.exit(1);
    setTimeout(waitForChild, 250);
  });
})();
