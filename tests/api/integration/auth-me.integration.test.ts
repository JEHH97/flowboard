import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "@api/app";
import { loadConfig } from "@api/platform/config";
import { DEMO_EMAIL } from "@api/platform/demo-account";

const suite = process.env.DATABASE_URL ? describe : describe.skip;

suite("GET /auth/me", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
  });
  afterAll(async () => {
    await app.close();
  });

  it("returns the signed-in user and null for anonymous requests", async () => {
    // No session at all is a normal bootstrap state: 200 null, so the
    // browser console stays clean on first visit.
    const anonymous = await app.inject({ method: "GET", url: "/auth/me" });
    expect(anonymous.statusCode).toBe(200);
    expect(anonymous.json()).toBeNull();

    // A refresh cookie without a valid access token still answers 401 so
    // the client knows to refresh and retry.
    const stale = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: "refresh_token=stale" },
    });
    expect(stale.statusCode).toBe(401);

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

  it("answers 400, not 500, for malformed ids in the path", async () => {
    const email = `uuid-${Date.now()}@example.com`;
    const registered = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email, password: "safe-test-password", displayName: "Uuid" },
    });
    const raw = registered.headers["set-cookie"];
    const cookie = (Array.isArray(raw) ? raw : raw ? [raw] : [])
      .map((value) => value.split(";")[0])
      .join("; ");
    for (const [method, url, payload] of [
      ["GET", "/boards/not-a-uuid", undefined],
      ["POST", "/boards/not-a-uuid/columns", { name: "X" }],
      [
        "PATCH",
        "/boards/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/cards/also-bad",
        { title: "X" },
      ],
    ] as const) {
      const response = await app.inject({
        method,
        url,
        headers: { cookie },
        payload,
      });
      expect(response.statusCode).toBe(400);
    }
  });

  it("rejects a stale-version card update with 409", async () => {
    const email = `version-${Date.now()}@example.com`;
    const registered = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email, password: "safe-test-password", displayName: "Ver" },
    });
    const raw = registered.headers["set-cookie"];
    const cookie = (Array.isArray(raw) ? raw : raw ? [raw] : [])
      .map((value) => value.split(";")[0])
      .join("; ");
    const boards = await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie },
    });
    const boardId = boards.json()[0].id as string;
    const column = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/columns`,
      headers: { cookie },
      payload: { name: "Doing" },
    });
    const card = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie },
      payload: { title: "Original", columnId: column.json().id, labels: [] },
    });
    const cardId = card.json().id as string;
    const version = card.json().version as number;

    const fresh = await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/cards/${cardId}`,
      headers: { cookie },
      payload: { title: "Edited once", version },
    });
    expect(fresh.statusCode).toBe(200);

    const stale = await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/cards/${cardId}`,
      headers: { cookie },
      payload: { title: "Stale overwrite", version },
    });
    expect(stale.statusCode).toBe(409);
  });
  it("never downgrades a membership when accepting an invite", async () => {
    const email = `invite-owner-${Date.now()}@example.com`;
    const registered = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email, password: "safe-test-password", displayName: "Own" },
    });
    const raw = registered.headers["set-cookie"];
    const cookie = (Array.isArray(raw) ? raw : raw ? [raw] : [])
      .map((value) => value.split(";")[0])
      .join("; ");
    const boards = await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie },
    });
    const boardId = boards.json()[0].id as string;

    // Anonymous accept is a normal needs-auth answer, not a 401.
    const anonymous = await app.inject({
      method: "POST",
      url: "/invites/some-token/accept",
      payload: {},
    });
    expect(anonymous.statusCode).toBe(200);
    expect(anonymous.json()).toMatchObject({ needsAuth: true });

    // Owner invites themselves as viewer and accepts: stays owner.
    const invite = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/invites`,
      headers: { cookie },
      payload: { email, role: "viewer" },
    });
    expect(invite.statusCode).toBe(201);
    const token = (invite.json().inviteUrl as string).split("/invite/")[1];
    const accepted = await app.inject({
      method: "POST",
      url: `/invites/${token}/accept`,
      headers: { cookie },
      payload: {},
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({ role: "owner" });
    const after = await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie },
    });
    expect(after.json()[0].role).toBe("owner");
  });
  it("rejects socket tickets as access tokens and editor board deletion", async () => {
    const email = `ticket-${Date.now()}@example.com`;
    const registered = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email, password: "safe-test-password", displayName: "Tick" },
    });
    const raw = registered.headers["set-cookie"];
    const cookie = (Array.isArray(raw) ? raw : raw ? [raw] : [])
      .map((value) => value.split(";")[0])
      .join("; ");
    const boards = await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie },
    });
    const boardId = boards.json()[0].id as string;
    const ticket = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/live-ticket`,
      headers: { cookie },
      payload: {},
    });
    expect(ticket.statusCode).toBe(200);
    const asAccess = await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie: `access_token=${ticket.json().ticket}` },
    });
    expect(asAccess.statusCode).toBe(401);

    // Editors can edit content but only the owner deletes the board.
    const editorEmail = `editor-${Date.now()}@example.com`;
    const editor = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: editorEmail,
        password: "safe-test-password",
        displayName: "Ed",
      },
    });
    const editorRaw = editor.headers["set-cookie"];
    const editorCookie = (
      Array.isArray(editorRaw) ? editorRaw : editorRaw ? [editorRaw] : []
    )
      .map((value) => value.split(";")[0])
      .join("; ");
    const invite = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/invites`,
      headers: { cookie },
      payload: { email: editorEmail, role: "editor" },
    });
    const token = (invite.json().inviteUrl as string).split("/invite/")[1];
    await app.inject({
      method: "POST",
      url: `/invites/${token}/accept`,
      headers: { cookie: editorCookie },
      payload: {},
    });
    const deletion = await app.inject({
      method: "DELETE",
      url: `/boards/${boardId}`,
      headers: { cookie: editorCookie },
    });
    expect(deletion.statusCode).toBe(403);
  });

  it("revokes a captured access token immediately on logout", async () => {
    const email = `logout-${Date.now()}@example.com`;
    const registered = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email,
        password: "safe-test-password",
        displayName: "Logout",
      },
    });
    expect(registered.statusCode).toBe(201);
    const raw = registered.headers["set-cookie"];
    const cookies = (Array.isArray(raw) ? raw : raw ? [raw] : []).map(
      (value) => value.split(";")[0]!,
    );
    const cookie = cookies.join("; ");
    const accessOnly = cookies.find((value) =>
      value.startsWith("access_token="),
    )!;

    const before = await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie: accessOnly },
    });
    expect(before.statusCode).toBe(200);

    const logout = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie },
      payload: {},
    });
    expect(logout.statusCode).toBe(200);

    // The captured access cookie must die with the session, not live
    // out its 15 minutes.
    const after = await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie: accessOnly },
    });
    expect(after.statusCode).toBe(401);
    const meAfter = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: accessOnly },
    });
    expect(meAfter.json()).toBeNull();
  });
  it("does not lock the public demo account out in demo mode, but keeps real accounts strict", async () => {
    const demoApp = await buildApp({
      config: loadConfig({ ...process.env, DEMO_MODE: "true" }),
    });
    try {
      // More demo logins than the strict credential limit (10/5min):
      // the demo password is public, so these must not 429. Wrong
      // password keeps the test independent of seed state.
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const response = await demoApp.inject({
          method: "POST",
          url: "/auth/login",
          payload: { email: DEMO_EMAIL, password: "wrong-password" },
        });
        expect(response.statusCode).not.toBe(429);
      }
      // A real account in the same demo-mode app stays strict.
      const email = `strict-${crypto.randomUUID()}@example.com`;
      let limited = false;
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const response = await demoApp.inject({
          method: "POST",
          url: "/auth/login",
          payload: { email, password: "wrong-password" },
        });
        if (response.statusCode === 429) limited = true;
      }
      expect(limited).toBe(true);
    } finally {
      await demoApp.close();
    }
  });
});
