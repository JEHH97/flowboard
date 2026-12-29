import { describe, expect, it } from "vitest";
import { loadConfig } from "@api/platform/config";

const strong = "a".repeat(48);
const strongRefresh = "b".repeat(48);

describe("loadConfig", () => {
  it("keeps convenient defaults outside production", () => {
    const config = loadConfig({});
    expect(config.isProduction).toBe(false);
    expect(config.webOrigins).toEqual(["http://localhost:3000"]);
    expect(config.port).toBe(4000);
  });

  it("fails fast in production without real secrets", () => {
    expect(() =>
      loadConfig({ NODE_ENV: "production", DATABASE_URL: "postgres://x" }),
    ).toThrow(/JWT_SECRET/);
    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        DATABASE_URL: "postgres://x",
        JWT_SECRET: "local-only-change-me-long-secret-value",
        REFRESH_TOKEN_SECRET: strongRefresh,
        WEB_ORIGIN: "https://flowboard.example.com",
      }),
    ).toThrow(/placeholder/);
    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        DATABASE_URL: "postgres://x",
        JWT_SECRET: strong,
        REFRESH_TOKEN_SECRET: strong,
        WEB_ORIGIN: "https://flowboard.example.com",
      }),
    ).toThrow(/must be different/);
  });

  it("keeps Redis optional and validates its URL", () => {
    expect(loadConfig({}).redisUrl).toBeUndefined();
    expect(loadConfig({}).redisRequired).toBe(false);
    expect(loadConfig({ REDIS_URL: "redis://localhost:6379" }).redisUrl).toBe(
      "redis://localhost:6379",
    );
    expect(() => loadConfig({ REDIS_URL: "http://localhost:6379" })).toThrow(
      /redis:\/\//,
    );
    expect(() => loadConfig({ REDIS_REQUIRED: "true" })).toThrow(/REDIS_URL/);
  });

  it("accepts a complete production configuration", () => {
    const config = loadConfig({
      NODE_ENV: "production",
      DATABASE_URL: "postgres://x",
      JWT_SECRET: strong,
      REFRESH_TOKEN_SECRET: strongRefresh,
      WEB_ORIGIN: "https://flowboard.example.com/",
      PORT: "4000",
    });
    expect(config.isProduction).toBe(true);
    expect(config.webOrigins).toEqual(["https://flowboard.example.com"]);
  });
});

describe("local-network origins", () => {
  it("accepts LAN/Tailscale origins on the web port in local mode", async () => {
    const { isAllowedOrigin, loadConfig: load } =
      await import("@api/platform/config");
    const local = load({ WEB_ORIGIN: "http://localhost:3001" });
    expect(local.allowLocalOrigins).toBe(true);
    for (const origin of [
      "http://localhost:3001",
      "http://192.168.1.50:3001",
      "http://100.64.1.2:3001",
      "http://10.0.0.5:3001",
      "http://172.25.25.196:3001",
      "http://my-pc.local:3001",
      "http://host.tail1234.ts.net:3001",
    ])
      expect(isAllowedOrigin(local, origin), origin).toBe(true);
    for (const origin of [
      "http://192.168.1.50:9999",
      "https://evil.example.com",
      "http://8.8.8.8:3001",
      "not a url",
      undefined,
    ])
      expect(isAllowedOrigin(local, origin), String(origin)).toBe(false);
  });

  it("keeps WEB_ORIGIN exact in production unless opted in", async () => {
    const { isAllowedOrigin, loadConfig: load } =
      await import("@api/platform/config");
    const base = {
      NODE_ENV: "production",
      DATABASE_URL: "postgres://x",
      JWT_SECRET: strong,
      REFRESH_TOKEN_SECRET: strongRefresh,
      WEB_ORIGIN: "https://flowboard.example.com",
    };
    const prod = load(base);
    expect(prod.allowLocalOrigins).toBe(false);
    expect(isAllowedOrigin(prod, "https://flowboard.example.com")).toBe(true);
    expect(isAllowedOrigin(prod, "http://192.168.1.10:3001")).toBe(false);
    const optedIn = load({
      ...base,
      WEB_ORIGIN: "http://localhost:3001",
      ALLOW_LOCAL_ORIGINS: "true",
    });
    expect(isAllowedOrigin(optedIn, "http://192.168.1.10:3001")).toBe(true);
    expect(isAllowedOrigin(optedIn, "https://evil.example.com")).toBe(false);
  });
  it("allows explicit loopback auth email for local Mailpit stacks", () => {
    const config = loadConfig({
      NODE_ENV: "production",
      DATABASE_URL: "postgres://x",
      JWT_SECRET: strong,
      REFRESH_TOKEN_SECRET: strongRefresh,
      WEB_ORIGIN: "http://localhost:3001",
      SMTP_URL: "smtp://mailpit:1025",
      SMTP_ALLOW_PLAINTEXT: "true",
      AUTH_EMAIL_MODE: "required",
      APP_PUBLIC_URL: "http://localhost:3001",
      MAIL_FROM: "Flowboard <no-reply@localhost>",
    });
    expect(config.authEmailEnabled).toBe(true);
  });
});
