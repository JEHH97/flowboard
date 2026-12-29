import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { buildApp } from "@api/app";
import { loadConfig } from "@api/platform/config";
import { db } from "@api/platform/db/index";
import { boards, users, workspaces } from "@api/platform/db/schema";
import { DEMO_EMAIL, seedDemoSprint } from "@api/modules/demo/seed";
import { purgeExpiredDemoSandboxes } from "@api/modules/demo/service";

const suite = process.env.DATABASE_URL ? describe : describe.skip;
const DEMO_PASSWORD = "flowboard-demo-password";

suite("ephemeral demo sandboxes", () => {
  let app: FastifyInstance;
  let uploadDir: string;
  let canonicalBoardId: string;

  const cookieOf = (headers: Record<string, unknown>) => {
    const raw = headers["set-cookie"];
    return (Array.isArray(raw) ? raw : raw ? [raw] : [])
      .map((value) => String(value).split(";")[0])
      .join("; ");
  };

  async function enterDemo() {
    const response = await app.inject({
      method: "POST",
      url: "/auth/demo-session",
      payload: {},
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      email: DEMO_EMAIL,
      isDemo: true,
    });
    const cookie = cookieOf(response.headers);
    const list = await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie },
    });
    expect(list.statusCode).toBe(200);
    const boardsList = list.json() as Array<{ id: string; name: string }>;
    expect(boardsList).toHaveLength(1);
    expect(boardsList[0]?.name).toBe("Sprint 24 · Plataforma");
    expect(boardsList[0]?.id).not.toBe(canonicalBoardId);
    return {
      cookie,
      userId: response.json().id as string,
      boardId: boardsList[0]?.id as string,
    };
  }

  async function boardTitles(cookie: string, boardId: string) {
    const board = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie },
    });
    expect(board.statusCode).toBe(200);
    return board
      .json()
      .columns.flatMap((column: { cards: Array<{ title: string }> }) =>
        column.cards.map((card) => card.title),
      ) as string[];
  }

  beforeAll(async () => {
    uploadDir = await mkdtemp(join(tmpdir(), "flowboard-demo-uploads-"));
    app = await buildApp({
      config: { ...loadConfig(), uploadDir, demoMode: true },
    });
    canonicalBoardId = (await seedDemoSprint({ demoPassword: DEMO_PASSWORD }))
      .boardId;
  });
  afterAll(async () => {
    await app.close();
  });

  it("isolates simultaneous sandboxes; content is free, identity is not", async () => {
    const a = await enterDemo();
    const b = await enterDemo();
    expect(a.userId).not.toBe(b.userId);
    expect(a.boardId).not.toBe(b.boardId);

    // A creates a board and a card; B sees neither.
    const created = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie: a.cookie },
      payload: { name: "Visitor board A", templateId: "simple-kanban" },
    });
    expect(created.statusCode).toBe(201);
    const visitorBoardId = created.json().id as string;
    const boardA = await app.inject({
      method: "GET",
      url: `/boards/${a.boardId}`,
      headers: { cookie: a.cookie },
    });
    const columnId = boardA.json().columns[0].id as string;
    const card = await app.inject({
      method: "POST",
      url: `/boards/${a.boardId}/cards`,
      headers: { cookie: a.cookie },
      payload: { columnId, title: "Only in sandbox A" },
    });
    expect(card.statusCode).toBe(201);
    expect(await boardTitles(b.cookie, b.boardId)).not.toContain(
      "Only in sandbox A",
    );
    const bBoards = await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie: b.cookie },
    });
    expect(
      (bBoards.json() as Array<{ name: string }>).map((row) => row.name),
    ).not.toContain("Visitor board A");

    // Realtime tickets do not cross sandboxes either.
    const ticket = await app.inject({
      method: "POST",
      url: `/boards/${a.boardId}/live-ticket`,
      headers: { cookie: b.cookie },
      payload: {},
    });
    expect(ticket.statusCode).toBe(403);
    const canonicalTicket = await app.inject({
      method: "POST",
      url: `/boards/${canonicalBoardId}/live-ticket`,
      headers: { cookie: a.cookie },
      payload: {},
    });
    expect(canonicalTicket.statusCode).toBe(403);

    // Rename + delete the visitor board, then delete the clone of
    // the canonical board itself: all content, all allowed.
    const renamed = await app.inject({
      method: "PATCH",
      url: `/boards/${visitorBoardId}`,
      headers: { cookie: a.cookie },
      payload: { name: "Renamed visitor board" },
    });
    expect(renamed.statusCode).toBe(200);
    for (const id of [visitorBoardId, a.boardId]) {
      const deleted = await app.inject({
        method: "DELETE",
        url: `/boards/${id}`,
        headers: { cookie: a.cookie },
      });
      expect(deleted.statusCode).toBe(204);
    }
    // The canonical board is untouched and B still has its clone.
    expect(await boardTitles(b.cookie, b.boardId)).toContain(
      "Spike: evaluate Redis pub/sub for multi-instance realtime",
    );

    // Identity / persistent access stays blocked in a sandbox.
    for (const mutation of [
      {
        method: "PATCH" as const,
        url: "/auth/profile",
        payload: { displayName: "Hijacked" },
      },
      {
        method: "POST" as const,
        url: "/auth/change-password",
        payload: {
          currentPassword: "whatever-password",
          newPassword: "hijacked-password",
        },
      },
      {
        method: "POST" as const,
        url: "/api-tokens",
        payload: { name: "x", scopes: ["read"] },
      },
      {
        method: "POST" as const,
        url: `/boards/${b.boardId}/webhooks`,
        payload: { url: "https://example.com/hook", events: ["*"] },
      },
      {
        method: "POST" as const,
        url: `/boards/${b.boardId}/invites`,
        payload: { email: "visitor@example.com", role: "editor" },
      },
      {
        method: "PATCH" as const,
        url: "/preferences",
        payload: { locale: "es" },
      },
    ]) {
      const response = await app.inject({
        ...mutation,
        headers: { cookie: b.cookie },
      });
      expect(response.statusCode, `${mutation.method} ${mutation.url}`).toBe(
        403,
      );
      expect(response.json().code).toBe("DEMO_READ_ONLY");
    }

    // Logout discards B's sandbox whole.
    const logout = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: b.cookie },
      payload: {},
    });
    expect(logout.statusCode).toBe(200);
    const [goneUser] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, b.userId));
    expect(goneUser).toBeUndefined();
    const [goneBoard] = await db
      .select({ id: boards.id })
      .from(boards)
      .where(eq(boards.id, b.boardId));
    expect(goneBoard).toBeUndefined();
    const meAfter = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: b.cookie },
    });
    expect(meAfter.statusCode).toBe(401);

    // A also leaves; re-entering shows the pristine canonical clone.
    await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: a.cookie },
      payload: {},
    });
    const again = await enterDemo();
    const titles = await boardTitles(again.cookie, again.boardId);
    expect(titles).not.toContain("Only in sandbox A");
    expect(titles).toContain(
      "Spike: evaluate Redis pub/sub for multi-instance realtime",
    );
    await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: again.cookie },
      payload: {},
    });
  });

  it("reaps abandoned sandboxes at TTL and keeps real users out", async () => {
    const abandoned = await enterDemo();
    await db
      .update(users)
      .set({ demoExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(users.id, abandoned.userId));
    // Expired sessions are dead before cleanup even runs.
    const me = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: abandoned.cookie },
    });
    expect(me.statusCode).toBe(401);
    expect(await purgeExpiredDemoSandboxes(uploadDir)).toBeGreaterThan(0);
    const [gone] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, abandoned.userId));
    expect(gone).toBeUndefined();
    const orphanWorkspaces = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.ownerId, abandoned.userId));
    expect(orphanWorkspaces).toHaveLength(0);

    // A real account sees neither the canonical board nor sandboxes.
    const email = `real-${crypto.randomUUID()}@example.com`;
    const registered = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email, password: "real-user-password", displayName: "Real" },
    });
    expect(registered.statusCode).toBe(201);
    const cookie = cookieOf(registered.headers);
    const list = await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie },
    });
    expect(
      (list.json() as Array<{ name: string }>).map((row) => row.name),
    ).toEqual(["My first board"]);
    const canonical = await app.inject({
      method: "GET",
      url: `/boards/${canonicalBoardId}`,
      headers: { cookie },
    });
    expect(canonical.statusCode).toBe(403);
  });

  it("expires after 2 h idle or 8 h absolute; activity renews, throttled", async () => {
    const hour = 3600_000;
    const expiryOf = async (userId: string) => {
      const [row] = await db
        .select({
          demoExpiresAt: users.demoExpiresAt,
          demoLastActivityAt: users.demoLastActivityAt,
          demoAbsoluteExpiresAt: users.demoAbsoluteExpiresAt,
        })
        .from(users)
        .where(eq(users.id, userId));
      return row;
    };

    // Fresh sandbox: idle deadline ~2 h, absolute cap ~8 h.
    const active = await enterDemo();
    const fresh = await expiryOf(active.userId);
    expect(fresh?.demoExpiresAt?.getTime()).toBeGreaterThan(
      Date.now() + 1.9 * hour,
    );
    expect(fresh?.demoExpiresAt?.getTime()).toBeLessThan(
      Date.now() + 2.1 * hour,
    );
    expect(fresh?.demoAbsoluteExpiresAt?.getTime()).toBeGreaterThan(
      Date.now() + 7.9 * hour,
    );
    expect(fresh?.demoAbsoluteExpiresAt?.getTime()).toBeLessThan(
      Date.now() + 8.1 * hour,
    );

    // Activity near the idle deadline renews the window.
    await db
      .update(users)
      .set({
        demoLastActivityAt: new Date(Date.now() - 1.9 * hour),
        demoExpiresAt: new Date(Date.now() + 0.1 * hour),
      })
      .where(eq(users.id, active.userId));
    const renewed = await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie: active.cookie },
    });
    expect(renewed.statusCode).toBe(200);
    const afterActivity = await expiryOf(active.userId);
    expect(afterActivity?.demoExpiresAt?.getTime()).toBeGreaterThan(
      Date.now() + 1.9 * hour,
    );
    expect(afterActivity?.demoLastActivityAt?.getTime()).toBeGreaterThan(
      Date.now() - 60_000,
    );

    // Renewal writes are throttled: fresh activity does not rewrite.
    const throttledExpiry = new Date(Date.now() + hour);
    await db
      .update(users)
      .set({
        demoLastActivityAt: new Date(Date.now() - 60_000),
        demoExpiresAt: throttledExpiry,
      })
      .where(eq(users.id, active.userId));
    await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie: active.cookie },
    });
    expect((await expiryOf(active.userId))?.demoExpiresAt?.getTime()).toBe(
      throttledExpiry.getTime(),
    );

    // Two idle hours: dead immediately, then reaped.
    await db
      .update(users)
      .set({
        demoLastActivityAt: new Date(Date.now() - 2 * hour),
        demoExpiresAt: new Date(Date.now() - 1000),
      })
      .where(eq(users.id, active.userId));
    const idleMe = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: active.cookie },
    });
    expect(idleMe.statusCode).toBe(401);
    expect(await purgeExpiredDemoSandboxes(uploadDir)).toBeGreaterThan(0);
    expect(await expiryOf(active.userId)).toBeUndefined();

    // Activity cannot push past the 8 h absolute cap.
    const capped = await enterDemo();
    const cap = new Date(Date.now() + 0.5 * hour);
    await db
      .update(users)
      .set({
        demoLastActivityAt: new Date(Date.now() - hour),
        demoExpiresAt: cap,
        demoAbsoluteExpiresAt: cap,
      })
      .where(eq(users.id, capped.userId));
    const cappedBoards = await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie: capped.cookie },
    });
    expect(cappedBoards.statusCode).toBe(200);
    expect((await expiryOf(capped.userId))?.demoExpiresAt?.getTime()).toBe(
      cap.getTime(),
    );
    await db
      .update(users)
      .set({
        demoExpiresAt: new Date(Date.now() - 1000),
        demoAbsoluteExpiresAt: new Date(Date.now() - 1000),
      })
      .where(eq(users.id, capped.userId));
    const cappedMe = await app.inject({
      method: "GET",
      url: "/auth/me",
      headers: { cookie: capped.cookie },
    });
    expect(cappedMe.statusCode).toBe(401);
    expect(await purgeExpiredDemoSandboxes(uploadDir)).toBeGreaterThan(0);
    expect(await expiryOf(capped.userId)).toBeUndefined();
  });

  it("demo credential login mints a sandbox, never the canonical account", async () => {
    const login = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: DEMO_EMAIL, password: DEMO_PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json()).toMatchObject({ email: DEMO_EMAIL, isDemo: true });
    const cookie = cookieOf(login.headers);
    const list = await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie },
    });
    const ids = (list.json() as Array<{ id: string }>).map((row) => row.id);
    expect(ids).not.toContain(canonicalBoardId);
    await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie },
      payload: {},
    });
  });
});
