import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "@api/app";
import { DEMO_EMAIL } from "@api/platform/demo-account";

const suite = process.env.DATABASE_URL ? describe : describe.skip;

function cookieOf(headers: Record<string, unknown>): string {
  const raw = headers["set-cookie"];
  return (Array.isArray(raw) ? raw : raw ? [raw] : [])
    .map((value) => String(value).split(";")[0])
    .join("; ");
}

suite("profile and password change", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
  });
  afterAll(async () => {
    await app.close();
  });

  it("renames the user, changes password and revokes old sessions", async () => {
    const email = `profile-${Date.now()}@example.com`;
    const registered = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email, password: "safe-test-password", displayName: "Before" },
    });
    expect(registered.statusCode).toBe(201);
    const cookie = cookieOf(registered.headers);

    const renamed = await app.inject({
      method: "PATCH",
      url: "/auth/profile",
      headers: { cookie },
      payload: { displayName: "After Rename" },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toMatchObject({
      email,
      displayName: "After Rename",
    });

    const wrong = await app.inject({
      method: "POST",
      url: "/auth/change-password",
      headers: { cookie },
      payload: {
        currentPassword: "not-the-password",
        newPassword: "new-safe-password",
      },
    });
    expect(wrong.statusCode).toBe(401);

    const changed = await app.inject({
      method: "POST",
      url: "/auth/change-password",
      headers: { cookie },
      payload: {
        currentPassword: "safe-test-password",
        newPassword: "new-safe-password",
      },
    });
    expect(changed.statusCode).toBe(200);
    const freshCookie = cookieOf(changed.headers);
    expect(freshCookie).not.toBe(cookie);

    // The old session is revoked: its access token no longer works.
    const stale = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie },
    });
    expect(stale.statusCode).toBe(401);

    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: freshCookie },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ displayName: "After Rename" });

    const oldLogin = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: "safe-test-password" },
    });
    expect(oldLogin.statusCode).toBe(401);
    const newLogin = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: "new-safe-password" },
    });
    expect(newLogin.statusCode).toBe(200);
  });

  it("protects the shared demo account from profile and password changes", async () => {
    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: DEMO_EMAIL, password: "flowboard-demo-password" },
    });
    if (login.statusCode !== 200) return; // demo seed not present in this DB
    const cookie = cookieOf(login.headers);
    const renamed = await app.inject({
      method: "PATCH",
      url: "/auth/profile",
      headers: { cookie },
      payload: { displayName: "Hijacked" },
    });
    expect(renamed.statusCode).toBe(403);
    const changed = await app.inject({
      method: "POST",
      url: "/auth/change-password",
      headers: { cookie },
      payload: {
        currentPassword: "flowboard-demo-password",
        newPassword: "hijacked-password",
      },
    });
    expect(changed.statusCode).toBe(403);
  });
});
