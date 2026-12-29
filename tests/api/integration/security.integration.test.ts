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
    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: DEMO_EMAIL, password: DEMO_PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json()).toMatchObject({ isDemo: true });
    const cookie = cookieOf(login.headers);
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
});
