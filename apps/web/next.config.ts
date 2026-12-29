import type { NextConfig } from "next";

/**
 * Security headers for every web response.
 *
 * CSP notes (kept compatible with Next, the PWA and realtime):
 * - script-src needs 'unsafe-inline' for Next's inline bootstrap and
 *   the pre-paint theme script in the root layout; 'unsafe-eval' is
 *   development-only (React Refresh), never in production builds.
 * - style-src 'unsafe-inline' covers Next/Tailwind inline styles.
 * - connect-src allows ws:/wss: on any host for the optional
 *   WS_PUBLIC_URL override and the `next dev` direct fallback;
 *   normally realtime is same-origin through the web tier, like
 *   HTTP API traffic via the /api proxy.
 * - img/font/media allow data:/blob: for avatars, icons and
 *   attachment previews; object-src and frame-ancestors are 'none'
 *   so the app can never be framed or load plugins.
 *
 * HSTS is opt-in (FLOWBOARD_ENABLE_HSTS=true) for HTTPS production
 * deploys only: sending it from the local http stack would pin
 * browsers to https on localhost/LAN hosts that have no TLS.
 */
const isDevelopment = process.env.NODE_ENV === "development";
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDevelopment ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'self' ws: wss:",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  ...(process.env.FLOWBOARD_ENABLE_HSTS === "true"
    ? [
        {
          key: "Strict-Transport-Security",
          value: "max-age=31536000; includeSubDomains",
        },
      ]
    : []),
];

const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      {
        source: "/auth/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
    ];
  },
};
export default config;
