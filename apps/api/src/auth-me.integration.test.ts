import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";

const suite = process.env.DATABASE_URL ? describe : describe.skip;

suite("GET /auth/me", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
  });
  afterAll(async () => {
    await app.close();
  });

  it("returns the signed-in user and rejects anonymous requests", async () => {
    const anonymous = await app.inject({ method: "GET", url: "/auth/me" });
    expect(anonymous.statusCode).toBe(401);

    const email = `me-${Date.now()}@example.com`;
    const registered = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email, password: "safe-test-password", displayName: "Me" },
    });
    expect(registered.statusCode).toBe(201);
    const raw = registered.headers["set-cookie"];
    const cookie = (Array.isArray(raw) ? raw : raw ? [raw] : [])
      .map((value) => value.split(";")[0])
      .join("; ");

    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ email, displayName: "Me" });
  });
});
