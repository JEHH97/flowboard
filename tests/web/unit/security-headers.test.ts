import { describe, expect, it } from "vitest";
import config from "../../../apps/web/next.config";

describe("web security headers", () => {
  it("sets CSP, nosniff, referrer and framing protection", async () => {
    expect(config.poweredByHeader).toBe(false);
    const rules = await config.headers?.();
    expect(rules).toHaveLength(2);
    const headers = new Map(
      (rules?.[0]?.headers ?? []).map((header) => [header.key, header.value]),
    );
    const csp = headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("connect-src 'self' ws: wss:");
    // Production CSP must not allow eval.
    expect(csp).not.toContain("'unsafe-eval'");
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headers.get("X-Frame-Options")).toBe("DENY");
    expect(headers.get("Referrer-Policy")).toBe(
      "strict-origin-when-cross-origin",
    );
    // HSTS is opt-in for HTTPS deploys; the local http stack must
    // not pin browsers to TLS it does not serve.
    expect(headers.has("Strict-Transport-Security")).toBe(false);
    const authHeaders = new Map(
      (
        rules?.find((rule) => rule.source === "/auth/:path*")?.headers ?? []
      ).map((header) => [header.key, header.value]),
    );
    expect(authHeaders.get("Cache-Control")).toBe("no-store");
    expect(authHeaders.get("Referrer-Policy")).toBe("no-referrer");
  });
});
