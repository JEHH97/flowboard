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
