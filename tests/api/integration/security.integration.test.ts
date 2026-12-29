import { createHash } from "node:crypto";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { buildApp } from "@api/app";
import { loadConfig } from "@api/platform/config";
import { db } from "@api/platform/db/index";
import {
  apiTokens,
  invitations,
  memberships,
  ownershipTransfers,
  users,
  webhooks,
} from "@api/platform/db/schema";
import { DEMO_EMAIL, seedDemoSprint } from "@api/modules/demo/seed";

const suite = process.env.DATABASE_URL ? describe : describe.skip;

const DEMO_PASSWORD = "security-test-demo-password";
const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

suite("security regressions", () => {
  let app: FastifyInstance;
  let uploadDir: string;

  function cookieOf(headers: Record<string, unknown>): string {
    const raw = headers["set-cookie"];
    return (Array.isArray(raw) ? raw : raw ? [raw] : [])
      .map((value) => String(value).split(";")[0])
      .join("; ");
  }

  async function register(name: string) {
    const email = `sec-${crypto.randomUUID()}@example.com`;
    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email, password: "security-test-password", displayName: name },
    });
    expect(response.statusCode).toBe(201);
    return {
      id: response.json().id as string,
      email,
      cookie: cookieOf(response.headers),
    };
  }

  async function makeBoard(cookie: string, name = "Security board") {
    const board = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie },
      payload: { name, templateId: "simple-kanban", includeSampleCards: false },
    });
    expect(board.statusCode).toBe(201);
    return board.json().id as string;
  }

  async function invite(
    ownerCookie: string,
    boardId: string,
    email: string,
    role: "editor" | "viewer",
  ) {
    const response = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/invites`,
      headers: { cookie: ownerCookie },
      payload: { email, role },
    });
    expect(response.statusCode).toBe(201);
    return response.json().inviteUrl.split("/invite/")[1] as string;
  }

  async function joinBoard(
    ownerCookie: string,
    boardId: string,
    member: { email: string; cookie: string },
    role: "editor" | "viewer",
  ) {
    const token = await invite(ownerCookie, boardId, member.email, role);
    const accepted = await app.inject({
      method: "POST",
      url: `/invites/${token}/accept`,
      headers: { cookie: member.cookie },
      payload: {},
    });
    expect(accepted.statusCode).toBe(200);
  }

  beforeAll(async () => {
    uploadDir = await mkdtemp(join(tmpdir(), "flowboard-sec-uploads-"));
    app = await buildApp({
      config: {
        ...loadConfig(),
        uploadDir,
        demoMode: false,
        attachmentsEnabled: true,
        webhooksEnabled: true,
      },
    });
  });
  afterAll(async () => {
    await app.close();
  });

  it("demo sandbox is read-only for settings but content is free", async () => {
    const seeded = await seedDemoSprint({ demoPassword: DEMO_PASSWORD });
    const canonicalBoardId = seeded.boardId;
    // Demo entry requires demo mode; the rest of this suite runs
    // with it off, so mint the sandbox through a demo-mode app
    // (same secrets/database, the cookie works on both).
    const demoApp = await buildApp({
      config: { ...loadConfig(), uploadDir, demoMode: true },
    });
    const login = await demoApp.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: DEMO_EMAIL, password: DEMO_PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json()).toMatchObject({ isDemo: true });
    const cookie = cookieOf(login.headers);
    await demoApp.close();
    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie },
    });
    expect(me.json()).toMatchObject({ email: DEMO_EMAIL, isDemo: true });
    const demoId = me.json().id as string;
    // Login minted an ephemeral sandbox clone, not the canonical
    // board; all content work below happens on the clone.
    const sandboxBoards = await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie },
    });
    const boardId = sandboxBoards.json()[0].id as string;
    expect(boardId).not.toBe(canonicalBoardId);
    const canonicalDelete = await app.inject({
      method: "DELETE",
      url: `/boards/${canonicalBoardId}`,
      headers: { cookie },
    });
    expect(canonicalDelete.statusCode).toBe(403);

    const members = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/members`,
      headers: { cookie },
    });
    const teammate = members
      .json()
      .members.find((member: { id: string }) => member.id !== demoId);
    expect(teammate).toBeTruthy();

    // Reads of settings stay available (UI shows them read-only).
    for (const url of ["/api-tokens", `/boards/${boardId}/webhooks`]) {
      const read = await app.inject({
        method: "GET",
        url,
        headers: { cookie },
      });
      expect(read.statusCode, url).toBe(200);
    }

    const randomId = crypto.randomUUID();
    const mutations: Array<{
      method: "POST" | "PATCH" | "DELETE";
      url: string;
      payload?: Record<string, unknown>;
    }> = [
      {
        method: "POST",
        url: "/api-tokens",
        payload: { name: "x", scopes: ["read", "write"] },
      },
      { method: "DELETE", url: `/api-tokens/${randomId}` },
      {
        method: "POST",
        url: `/boards/${boardId}/webhooks`,
        payload: { url: "https://example.com/hook", events: ["*"] },
      },
      {
        method: "DELETE",
        url: `/boards/${boardId}/webhooks/${randomId}`,
      },
      {
        method: "POST",
        url: `/boards/${boardId}/invites`,
        payload: { email: "visitor@example.com", role: "editor" },
      },
      {
        method: "PATCH",
        url: `/boards/${boardId}/members/${teammate.id}`,
        payload: { role: "viewer" },
      },
      {
        method: "DELETE",
        url: `/boards/${boardId}/members/${teammate.id}`,
      },
      {
        method: "DELETE",
        url: `/boards/${boardId}/invites/${randomId}`,
      },
      { method: "POST", url: `/boards/${boardId}/members/leave`, payload: {} },
      {
        method: "PATCH",
        url: "/preferences",
        payload: { locale: "es" },
      },
      { method: "POST", url: "/notifications/read-all", payload: {} },
      {
        method: "POST",
        url: `/notifications/${randomId}/read`,
        payload: {},
      },
      {
        method: "PATCH",
        url: "/auth/profile",
        payload: { displayName: "Hijacked" },
      },
      {
        method: "POST",
        url: "/auth/change-password",
        payload: {
          currentPassword: DEMO_PASSWORD,
          newPassword: "hijacked-password",
        },
      },
    ];
    for (const mutation of mutations) {
      const response = await app.inject({
        method: mutation.method,
        url: mutation.url,
        headers: { cookie },
        payload: mutation.payload,
      });
      expect(response.statusCode, `${mutation.method} ${mutation.url}`).toBe(
        403,
      );
      expect(response.json().code).toBe("DEMO_READ_ONLY");
    }
    for (const format of ["export.json", "export.csv", "export.zip"]) {
      const exported = await app.inject({
        method: "GET",
        url: `/boards/${boardId}/${format}`,
        headers: { cookie },
      });
      // Exporting your own sandbox content is content, not access.
      expect(exported.statusCode, format).toBe(200);
    }

    // Collaboration still works: create a card and comment on it.
    const board = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie },
    });
    const columnId = board.json().columns[0].id as string;
    const card = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie },
      payload: { columnId, title: "Visitor card (security test)" },
    });
    expect(card.statusCode).toBe(201);
    const comment = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${card.json().id}/comments`,
      headers: { cookie },
      payload: { body: "Visitor comment (security test)" },
    });
    expect(comment.statusCode).toBe(201);

    // The demo address is reserved and cannot be invited or accept.
    const registerDemo = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: DEMO_EMAIL,
        password: "security-test-password",
        displayName: "Impostor",
      },
    });
    expect(registerDemo.statusCode).toBe(409);

    const owner = await register("Invite Owner");
    const ownerBoard = await makeBoard(owner.cookie);
    const inviteDemo = await app.inject({
      method: "POST",
      url: `/boards/${ownerBoard}/invites`,
      headers: { cookie: owner.cookie },
      payload: { email: DEMO_EMAIL, role: "editor" },
    });
    expect(inviteDemo.statusCode).toBe(403);

    // Even a directly-planted invitation cannot be accepted by demo.
    const plantedToken = `planted-${crypto.randomUUID()}`;
    await db.insert(invitations).values({
      boardId: ownerBoard,
      email: DEMO_EMAIL,
      role: "editor",
      tokenHash: sha256(plantedToken),
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const accept = await app.inject({
      method: "POST",
      url: `/invites/${plantedToken}/accept`,
      headers: { cookie },
      payload: {},
    });
    expect(accept.statusCode).toBe(403);
    await db
      .delete(invitations)
      .where(eq(invitations.tokenHash, sha256(plantedToken)));
  });

  it("seed restore revokes demo tokens, webhooks and invitations", async () => {
    const seeded = await seedDemoSprint({ demoPassword: DEMO_PASSWORD });
    const [demo] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, DEMO_EMAIL))
      .limit(1);
    if (!demo) throw new Error("demo user missing");
    const [token] = await db
      .insert(apiTokens)
      .values({
        userId: demo.id,
        name: "visitor token",
        tokenHash: sha256(`visitor-${crypto.randomUUID()}`),
        scopes: ["read", "write"],
      })
      .returning();
    const [hook] = await db
      .insert(webhooks)
      .values({
        boardId: seeded.boardId,
        url: "https://example.com/hook",
        secret: "visitor-secret",
        events: ["*"],
      })
      .returning();
    const [pending] = await db
      .insert(invitations)
      .values({
        boardId: seeded.boardId,
        email: "visitor@example.com",
        role: "editor",
        tokenHash: sha256(`visitor-invite-${crypto.randomUUID()}`),
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning();
    if (!token || !hook || !pending) throw new Error("setup failed");

    await seedDemoSprint({ demoPassword: DEMO_PASSWORD });

    const [tokenAfter] = await db
      .select()
      .from(apiTokens)
      .where(eq(apiTokens.id, token.id))
      .limit(1);
    expect(tokenAfter?.revokedAt).not.toBeNull();
    expect(
      await db.select().from(webhooks).where(eq(webhooks.id, hook.id)),
    ).toHaveLength(0);
    expect(
      await db.select().from(invitations).where(eq(invitations.id, pending.id)),
    ).toHaveLength(0);
  });

  it("templates of a foreign board are not listed (IDOR)", async () => {
    const owner = await register("Template Owner");
    const outsider = await register("Template Outsider");
    const boardId = await makeBoard(owner.cookie);
    const saved = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/save-as-template`,
      headers: { cookie: owner.cookie },
      payload: {
        name: "Secret flow",
        scope: "board",
        includeCards: true,
        includeAutomations: false,
        includeChecklists: false,
      },
    });
    expect(saved.statusCode).toBe(201);
    const listed = await app.inject({
      method: "GET",
      url: `/templates?boardId=${boardId}`,
      headers: { cookie: outsider.cookie },
    });
    expect(listed.statusCode).toBe(200);
    expect(
      listed
        .json()
        .items.some((item: { id: string }) => item.id === saved.json().id),
    ).toBe(false);
  });

  it("ownership offer dies when the recipient is removed", async () => {
    const owner = await register("Transfer Owner");
    const editor = await register("Transfer Editor");
    const boardId = await makeBoard(owner.cookie);
    await joinBoard(owner.cookie, boardId, editor, "editor");
    const offer = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/ownership-transfer`,
      headers: { cookie: owner.cookie },
      payload: { toUserId: editor.id },
    });
    expect(offer.statusCode).toBe(201);
    const removed = await app.inject({
      method: "DELETE",
      url: `/boards/${boardId}/members/${editor.id}`,
      headers: { cookie: owner.cookie },
    });
    expect(removed.statusCode).toBe(204);
    const accept = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/ownership-transfer/${offer.json().id}/accept`,
      headers: { cookie: editor.cookie },
      payload: {},
    });
    expect(accept.statusCode).toBe(409);

    // Even a directly-planted pending offer to a non-member must not
    // demote the owner on accept.
    const [planted] = await db
      .insert(ownershipTransfers)
      .values({
        boardId,
        fromUserId: owner.id,
        toUserId: editor.id,
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      .returning();
    if (!planted) throw new Error("setup failed");
    const acceptPlanted = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/ownership-transfer/${planted.id}/accept`,
      headers: { cookie: editor.cookie },
      payload: {},
    });
    expect(acceptPlanted.statusCode).toBe(409);
    const owners = await db
      .select()
      .from(memberships)
      .where(
        and(eq(memberships.boardId, boardId), eq(memberships.role, "owner")),
      );
    expect(owners.map((row) => row.userId)).toEqual([owner.id]);

    const badTarget = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/ownership-transfer`,
      headers: { cookie: owner.cookie },
      payload: { toUserId: "not-a-uuid" },
    });
    expect(badTarget.statusCode).toBe(400);
  });

  it("viewers cannot export or save a board as template", async () => {
    const owner = await register("Export Owner");
    const viewer = await register("Export Viewer");
    const boardId = await makeBoard(owner.cookie);
    await joinBoard(owner.cookie, boardId, viewer, "viewer");
    for (const format of ["export.json", "export.csv", "export.zip"]) {
      const exported = await app.inject({
        method: "GET",
        url: `/boards/${boardId}/${format}`,
        headers: { cookie: viewer.cookie },
      });
      expect(exported.statusCode, format).toBe(403);
    }
    const saved = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/save-as-template`,
      headers: { cookie: viewer.cookie },
      payload: {
        name: "Viewer copy",
        scope: "private",
        includeCards: true,
        includeAutomations: false,
        includeChecklists: false,
      },
    });
    expect(saved.statusCode).toBe(403);
  });

  it("CSV export neutralises formula titles", async () => {
    const owner = await register("Csv Owner");
    const boardId = await makeBoard(owner.cookie);
    const board = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie: owner.cookie },
    });
    const columnId = board.json().columns[0].id as string;
    const card = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie: owner.cookie },
      payload: { columnId, title: "=2+2" },
    });
    expect(card.statusCode).toBe(201);
    const csv = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/export.csv`,
      headers: { cookie: owner.cookie },
    });
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain(`"'=2+2"`);
  });

  it("malformed cursors are 400, not 500", async () => {
    const user = await register("Cursor User");
    const search = await app.inject({
      method: "GET",
      url: "/search?q=card&cursor=not-a-cursor",
      headers: { cookie: user.cookie },
    });
    expect(search.statusCode).toBe(400);
    const notifications = await app.inject({
      method: "GET",
      url: "/notifications?cursor=not-a-cursor",
      headers: { cookie: user.cookie },
    });
    expect(notifications.statusCode).toBe(400);
  });

  it("card links cannot target a card from another board", async () => {
    const owner = await register("Link Owner");
    const boardA = await makeBoard(owner.cookie, "Board A");
    const boardB = await makeBoard(owner.cookie, "Board B");
    const loadedB = await app.inject({
      method: "GET",
      url: `/boards/${boardB}`,
      headers: { cookie: owner.cookie },
    });
    const columnB = loadedB.json().columns[0].id as string;
    const cardB = await app.inject({
      method: "POST",
      url: `/boards/${boardB}/cards`,
      headers: { cookie: owner.cookie },
      payload: { columnId: columnB, title: "Card on B" },
    });
    expect(cardB.statusCode).toBe(201);
    const link = await app.inject({
      method: "POST",
      url: `/boards/${boardA}/cards/${cardB.json().id}/links`,
      headers: { cookie: owner.cookie },
      payload: { url: "https://example.com", title: "x" },
    });
    expect(link.statusCode).toBe(404);
  });

  it("webhooks are owner-only with validated events and a cap", async () => {
    const owner = await register("Webhook Owner");
    const editor = await register("Webhook Editor");
    const boardId = await makeBoard(owner.cookie);
    await joinBoard(owner.cookie, boardId, editor, "editor");
    const list = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/webhooks`,
      headers: { cookie: editor.cookie },
    });
    expect(list.statusCode).toBe(403);
    const create = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/webhooks`,
      headers: { cookie: editor.cookie },
      payload: { url: "https://example.com/hook", events: ["*"] },
    });
    expect(create.statusCode).toBe(403);
    const badEvent = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/webhooks`,
      headers: { cookie: owner.cookie },
      payload: { url: "https://example.com/hook", events: ["bogus.event"] },
    });
    expect(badEvent.statusCode).toBe(400);
    await db.insert(webhooks).values(
      Array.from({ length: 10 }, (_, index) => ({
        boardId,
        url: `https://example.com/hook-${index}`,
        secret: `secret-${index}`,
        events: ["*"],
      })),
    );
    const overflow = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/webhooks`,
      headers: { cookie: owner.cookie },
      payload: { url: "https://example.com/hook", events: ["card.created"] },
    });
    expect(overflow.statusCode).toBe(409);
  });

  it("API tokens are capped and expiry is bounded", async () => {
    const user = await register("Token User");
    const tooLong = await app.inject({
      method: "POST",
      url: "/api-tokens",
      headers: { cookie: user.cookie },
      payload: { name: "long", scopes: ["read"], expiresInDays: 366 },
    });
    expect(tooLong.statusCode).toBe(400);
    await db.insert(apiTokens).values(
      Array.from({ length: 10 }, (_, index) => ({
        userId: user.id,
        name: `token-${index}`,
        tokenHash: sha256(`cap-${user.id}-${index}`),
        scopes: ["read"],
      })),
    );
    const overflow = await app.inject({
      method: "POST",
      url: "/api-tokens",
      headers: { cookie: user.cookie },
      payload: { name: "one more", scopes: ["read"] },
    });
    expect(overflow.statusCode).toBe(409);
  });

  it("invitation spam to one email is rate limited", async () => {
    const owner = await register("Spam Owner");
    const boardId = await makeBoard(owner.cookie);
    const email = `spam-${crypto.randomUUID()}@example.com`;
    for (let attempt = 0; attempt < 3; attempt += 1)
      await invite(owner.cookie, boardId, email, "viewer");
    const fourth = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/invites`,
      headers: { cookie: owner.cookie },
      payload: { email, role: "viewer" },
    });
    expect(fourth.statusCode).toBe(429);
  });

  it("attachments are sniffed and board deletion cleans files", async () => {
    const owner = await register("Attachment Owner");
    const boardId = await makeBoard(owner.cookie);
    const board = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie: owner.cookie },
    });
    const columnId = board.json().columns[0].id as string;
    const card = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie: owner.cookie },
      payload: { columnId, title: "With attachment" },
    });
    const cardId = card.json().id as string;
    const disguised = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${cardId}/attachments`,
      headers: {
        cookie: owner.cookie,
        "content-type": "image/png",
        "x-file-name": encodeURIComponent("evil.png"),
      },
      payload: Buffer.from("<!DOCTYPE html><script>alert(1)</script>"),
    });
    expect(disguised.statusCode).toBe(400);
    const badName = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${cardId}/attachments`,
      headers: {
        cookie: owner.cookie,
        "content-type": "text/plain",
        "x-file-name": "%E0%A4%A",
      },
      payload: Buffer.from("hello"),
    });
    expect(badName.statusCode).toBe(400);

    const upload = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${cardId}/attachments`,
      headers: {
        cookie: owner.cookie,
        "content-type": "text/plain",
        "x-file-name": encodeURIComponent("notes.txt"),
      },
      payload: Buffer.from("hello flowboard"),
    });
    expect(upload.statusCode).toBe(201);
    const boardDir = join(uploadDir, boardId);
    expect(await readdir(boardDir)).toHaveLength(1);

    const deleted = await app.inject({
      method: "DELETE",
      url: `/boards/${boardId}`,
      headers: { cookie: owner.cookie },
    });
    expect(deleted.statusCode).toBe(204);
    await expect(readdir(boardDir)).rejects.toThrow();
  });

  it("demo gate: demoMode off refuses demo-session and demo login", async () => {
    await seedDemoSprint({ demoPassword: DEMO_PASSWORD });
    const session = await app.inject({
      method: "POST",
      url: "/auth/demo-session",
      payload: {},
    });
    expect(session.statusCode).toBe(503);
    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: DEMO_EMAIL, password: DEMO_PASSWORD },
    });
    expect(login.statusCode).toBe(503);
  });

  it("reserved demo domain cannot be registered", async () => {
    for (const email of [
      "someone@flowboard.dev",
      "maya.chen@demo.flowboard.dev",
      "anyone@sub.flowboard.dev",
    ]) {
      const response = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: { email, password: "security-test-password" },
      });
      expect(response.statusCode, email).toBe(409);
    }
  });

  it("refresh reuse revokes the whole session family", async () => {
    const user = await register("Reuse User");
    const refreshed = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: user.cookie },
      payload: {},
    });
    expect(refreshed.statusCode).toBe(200);
    const rotatedCookie = cookieOf(refreshed.headers);
    // Replay the rotated-away refresh token.
    const replay = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: user.cookie },
      payload: {},
    });
    expect(replay.statusCode).toBe(401);
    // The legitimately rotated successor dies with the family.
    const successor = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: rotatedCookie },
      payload: {},
    });
    expect(successor.statusCode).toBe(401);
  });

  it("logout requires a real credential", async () => {
    const anonymous = await app.inject({
      method: "POST",
      url: "/auth/logout",
      payload: {},
    });
    expect(anonymous.statusCode).toBe(401);
    const forged = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: "refresh_token=not-a-token" },
      payload: {},
    });
    expect(forged.statusCode).toBe(401);
  });

  it("password change needs 10+ chars and revokes API tokens", async () => {
    const user = await register("Password User");
    const created = await app.inject({
      method: "POST",
      url: "/api-tokens",
      headers: { cookie: user.cookie },
      payload: { name: "default expiry", scopes: ["read"] },
    });
    expect(created.statusCode).toBe(201);
    const expiresAt = new Date(created.json().expiresAt).getTime();
    const days = (expiresAt - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(89);
    expect(days).toBeLessThan(91);
    const short = await app.inject({
      method: "POST",
      url: "/auth/change-password",
      headers: { cookie: user.cookie },
      payload: {
        currentPassword: "security-test-password",
        newPassword: "short9chr",
      },
    });
    expect(short.statusCode).toBe(400);
    const changed = await app.inject({
      method: "POST",
      url: "/auth/change-password",
      headers: { cookie: user.cookie },
      payload: {
        currentPassword: "security-test-password",
        newPassword: "a-brand-new-password",
      },
    });
    expect(changed.statusCode).toBe(200);
    const [token] = await db
      .select({ revokedAt: apiTokens.revokedAt })
      .from(apiTokens)
      .where(eq(apiTokens.id, created.json().id));
    expect(token?.revokedAt).toBeTruthy();
  });

  it("departure and demotion disable creator artifacts", async () => {
    const owner = await register("Artifact Owner");
    const editor = await register("Artifact Editor");
    const boardId = await makeBoard(owner.cookie);
    await joinBoard(owner.cookie, boardId, editor, "editor");
    const board = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie: owner.cookie },
    });
    const columnId = board.json().columns[0].id as string;
    const rule = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/automations`,
      headers: { cookie: editor.cookie },
      payload: {
        trigger: { type: "checklist.completed" },
        conditions: { columnId: null, labelId: null },
        action: { type: "move", columnId, position: "bottom" },
        enabled: true,
      },
    });
    expect(rule.statusCode).toBe(201);
    const button = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/card-buttons`,
      headers: { cookie: editor.cookie },
      payload: {
        name: "Urgent",
        action: { type: "set_priority", priority: "urgent" },
      },
    });
    expect(button.statusCode).toBe(201);
    const demoted = await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/members/${editor.id}`,
      headers: { cookie: owner.cookie },
      payload: { role: "viewer" },
    });
    expect(demoted.statusCode).toBe(200);
    const rules = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/automations`,
      headers: { cookie: owner.cookie },
    });
    expect(
      rules.json().find((entry: { id: string }) => entry.id === rule.json().id)
        .enabled,
    ).toBe(false);
    const buttons = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/card-buttons`,
      headers: { cookie: owner.cookie },
    });
    expect(buttons.json().items).toHaveLength(0);
  });

  it("ownership transfer disables the outgoing owner's webhooks", async () => {
    const owner = await register("Transfer Owner");
    const editor = await register("Transfer Editor");
    const boardId = await makeBoard(owner.cookie);
    await joinBoard(owner.cookie, boardId, editor, "editor");
    const hook = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/webhooks`,
      headers: { cookie: owner.cookie },
      payload: { url: "https://example.com/hook", events: ["*"] },
    });
    expect(hook.statusCode).toBe(201);
    const offer = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/ownership-transfer`,
      headers: { cookie: owner.cookie },
      payload: { toUserId: editor.id },
    });
    expect(offer.statusCode).toBe(201);
    const accepted = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/ownership-transfer/${offer.json().id}/accept`,
      headers: { cookie: editor.cookie },
      payload: {},
    });
    expect(accepted.statusCode).toBe(200);
    const [row] = await db
      .select({ enabled: webhooks.enabled })
      .from(webhooks)
      .where(eq(webhooks.id, hook.json().id));
    expect(row?.enabled).toBe(false);
  });

  it("permanent card deletion removes attachment files", async () => {
    const owner = await register("File Owner");
    const boardId = await makeBoard(owner.cookie);
    const board = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie: owner.cookie },
    });
    const columnId = board.json().columns[0].id as string;
    const card = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie: owner.cookie },
      payload: { columnId, title: "File card" },
    });
    const cardId = card.json().id as string;
    const upload = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${cardId}/attachments`,
      headers: {
        cookie: owner.cookie,
        "content-type": "text/plain",
        "x-file-name": encodeURIComponent("notes.txt"),
      },
      payload: Buffer.from("hello flowboard"),
    });
    expect(upload.statusCode).toBe(201);
    const cardDir = join(uploadDir, boardId, cardId);
    expect(await readdir(cardDir)).toHaveLength(1);
    const download = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/cards/${cardId}/attachments/${upload.json().id}/download`,
      headers: { cookie: owner.cookie },
    });
    expect(download.headers["content-security-policy"]).toContain("sandbox");
    await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${cardId}/archive`,
      headers: { cookie: owner.cookie },
      payload: {},
    });
    const deleted = await app.inject({
      method: "DELETE",
      url: `/boards/${boardId}/cards/${cardId}`,
      headers: { cookie: owner.cookie },
    });
    expect(deleted.statusCode).toBe(204);
    expect(await readdir(cardDir)).toHaveLength(0);
  });

  it("import drops unknown automations, respects enabled, pairs by id", async () => {
    const owner = await register("Import Owner");
    const cards = Array.from({ length: 250 }, (_, index) => ({
      column: "Todo",
      title: `Imported ${index}`,
      description: "",
      labels: [],
      priority: "none",
      checklist: [],
      comments:
        index === 249 ? [{ authorName: "Ana", body: "last card comment" }] : [],
      links:
        index === 249
          ? [{ url: "https://example.com/last", title: "last" }]
          : [],
    }));
    const imported = await app.inject({
      method: "POST",
      url: "/boards/import",
      headers: { cookie: owner.cookie },
      payload: {
        format: "flowboard-board/v1",
        board: { name: "Imported security board" },
        columns: [{ name: "Todo" }, { name: "Done" }],
        labels: [],
        cards,
        automations: [
          {
            trigger: { type: "checklist.completed" },
            conditions: { column: null, label: null },
            action: { type: "explode_everything" },
            enabled: true,
          },
          {
            trigger: { type: "checklist.completed" },
            conditions: { column: null, label: null },
            action: { type: "move", column: "Done", position: "bottom" },
            enabled: false,
          },
        ],
      },
    });
    expect(imported.statusCode).toBe(201);
    const boardId = imported.json().id as string;
    const rules = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/automations`,
      headers: { cookie: owner.cookie },
    });
    expect(rules.json()).toHaveLength(1);
    expect(rules.json()[0].enabled).toBe(false);
    expect(rules.json()[0].action.type).toBe("move");
    const snapshot = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie: owner.cookie },
    });
    const todo = snapshot
      .json()
      .columns.find((column: { name: string }) => column.name === "Todo");
    expect(todo.totalCards).toBe(250);
    const page = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/cards?columnId=${todo.id}&limit=500`,
      headers: { cookie: owner.cookie },
    });
    const last = page
      .json()
      .items.find((card: { title: string }) => card.title === "Imported 249");
    const comments = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/cards/${last.id}/comments`,
      headers: { cookie: owner.cookie },
    });
    expect(comments.json().items[0].body).toContain("last card comment");
    const links = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/cards/${last.id}/links`,
      headers: { cookie: owner.cookie },
    });
    expect(links.json()).toHaveLength(1);
  });

  it("pagination limits are strict and bulk checklist is all-or-nothing", async () => {
    const owner = await register("Paging Owner");
    for (const url of [
      "/notifications?limit=abc",
      "/notifications?limit=1.5",
      "/notifications?limit=0",
    ]) {
      const response = await app.inject({
        method: "GET",
        url,
        headers: { cookie: owner.cookie },
      });
      expect(response.statusCode, url).toBe(400);
    }
    const boardId = await makeBoard(owner.cookie);
    const board = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie: owner.cookie },
    });
    const columnId = board.json().columns[0].id as string;
    const card = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie: owner.cookie },
      payload: { columnId, title: "Bulk card" },
    });
    const cardId = card.json().id as string;
    const badLimit = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/cards/${cardId}/comments?limit=2.5`,
      headers: { cookie: owner.cookie },
    });
    expect(badLimit.statusCode).toBe(400);
    const overflow = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${cardId}/checklist/bulk`,
      headers: { cookie: owner.cookie },
      payload: {
        items: Array.from({ length: 51 }, (_, i) => `item ${i}`),
      },
    });
    expect(overflow.statusCode).toBe(400);
    const checklist = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/cards/${cardId}/checklist`,
      headers: { cookie: owner.cookie },
    });
    expect(checklist.json().items).toHaveLength(0);
  });

  it("viewer listing automations does not mutate; editor listing cleans up", async () => {
    const owner = await register("Rule Owner");
    const viewer = await register("Rule Viewer");
    const boardId = await makeBoard(owner.cookie);
    await joinBoard(owner.cookie, boardId, viewer, "viewer");
    const label = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/labels`,
      headers: { cookie: owner.cookie },
      payload: { name: "Doomed", color: "#d64545" },
    });
    expect(label.statusCode).toBe(201);
    const rule = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/automations`,
      headers: { cookie: owner.cookie },
      payload: {
        trigger: { type: "checklist.completed" },
        conditions: { columnId: null, labelId: null },
        action: { type: "add_label", labelId: label.json().id },
        enabled: true,
      },
    });
    expect(rule.statusCode).toBe(201);
    const deletedLabel = await app.inject({
      method: "DELETE",
      url: `/boards/${boardId}/labels/${label.json().id}`,
      headers: { cookie: owner.cookie },
    });
    expect(deletedLabel.statusCode).toBe(204);
    const viewerList = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/automations`,
      headers: { cookie: viewer.cookie },
    });
    expect(
      viewerList
        .json()
        .find((entry: { id: string }) => entry.id === rule.json().id).enabled,
    ).toBe(true);
    const ownerList = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/automations`,
      headers: { cookie: owner.cookie },
    });
    expect(
      ownerList
        .json()
        .find((entry: { id: string }) => entry.id === rule.json().id).enabled,
    ).toBe(false);
  });

  it("rate limits key on the real client behind the web tier", async () => {
    const email = `ratelimit-${crypto.randomUUID()}@example.com`;
    const attempt = (headers: Record<string, string>, remoteAddress: string) =>
      app.inject({
        method: "POST",
        url: "/auth/login",
        headers,
        remoteAddress,
        payload: { email, password: "wrong-password" },
      });
    // Ten failures from one real client (vouched by the web tier).
    for (let i = 0; i < 10; i += 1) {
      const response = await attempt(
        { "x-flowboard-client-ip": "192.0.2.10" },
        "127.0.0.1",
      );
      expect(response.statusCode).toBe(401);
    }
    const limited = await attempt(
      { "x-flowboard-client-ip": "192.0.2.10" },
      "127.0.0.1",
    );
    expect(limited.statusCode).toBe(429);
    // A different real client behind the same web tier is unaffected.
    const other = await attempt(
      { "x-flowboard-client-ip": "192.0.2.11" },
      "127.0.0.1",
    );
    expect(other.statusCode).toBe(401);
    // Direct public peer spoofing the header shares its own bucket.
    for (let i = 0; i < 10; i += 1) {
      const response = await attempt(
        { "x-flowboard-client-ip": `192.0.2.${20 + i}` },
        "198.51.100.99",
      );
      expect(response.statusCode).toBe(401);
    }
    const spoofLimited = await attempt(
      { "x-flowboard-client-ip": "192.0.2.250" },
      "198.51.100.99",
    );
    expect(spoofLimited.statusCode).toBe(429);
  });
});
