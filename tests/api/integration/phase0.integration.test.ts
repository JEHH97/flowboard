import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { buildApp } from "@api/app";
import { db } from "@api/platform/db/index";
import { cardLabels, cards } from "@api/platform/db/schema";

const suite = process.env.DATABASE_URL ? describe : describe.skip;

interface CardJson {
  id: string;
  title: string;
  order: number;
  version: number;
  columnId: string;
  labels: string[];
}
interface ColumnJson {
  id: string;
  name: string;
  order: number;
  version: number;
  cards: CardJson[];
}

suite("Phase 0 backend stabilization", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
  });
  afterAll(async () => {
    await app.close();
  });

  async function register(email: string) {
    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email, password: "safe-test-password" },
    });
    expect(response.statusCode).toBe(201);
    const raw = response.headers["set-cookie"];
    const cookie = (Array.isArray(raw) ? raw : raw ? [raw] : [])
      .map((value) => value.split(";")[0])
      .join("; ");
    return { cookie, userId: (response.json() as { id: string }).id };
  }

  async function setupBoard(cookie: string) {
    const board = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie },
      payload: { name: "Phase 0 board" },
    });
    expect(board.statusCode).toBe(201);
    return (board.json() as { id: string }).id;
  }

  async function createColumn(cookie: string, boardId: string, name: string) {
    const response = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/columns`,
      headers: { cookie },
      payload: { name },
    });
    expect(response.statusCode).toBe(201);
    return response.json() as ColumnJson;
  }

  async function createCard(
    cookie: string,
    boardId: string,
    columnId: string,
    title: string,
    labels: string[] = [],
  ) {
    const response = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie },
      payload: { title, columnId, labels },
    });
    expect(response.statusCode).toBe(201);
    return response.json() as CardJson;
  }

  async function readBoard(cookie: string, boardId: string) {
    const response = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    return response.json() as { columns: ColumnJson[] };
  }

  it("orders cards and columns on the server with optimistic concurrency", async () => {
    const { cookie } = await register(
      `order-${crypto.randomUUID()}@flowboard.dev`,
    );
    const boardId = await setupBoard(cookie);
    const first = await createColumn(cookie, boardId, "First");
    const second = await createColumn(cookie, boardId, "Second");
    expect(second.order).toBeGreaterThan(first.order);

    const a = await createCard(cookie, boardId, first.id, "A");
    const b = await createCard(cookie, boardId, first.id, "B");
    const c = await createCard(cookie, boardId, first.id, "C");
    expect([a.order, b.order, c.order]).toEqual([1024, 2048, 3072]);

    const moved = await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/cards/${c.id}/move`,
      headers: { cookie },
      payload: { columnId: first.id, version: c.version, beforeCardId: a.id },
    });
    expect(moved.statusCode).toBe(200);
    const movedCard = moved.json() as CardJson;
    expect(movedCard.version).toBe(c.version + 1);
    expect(movedCard.order).toBeLessThan(a.order);

    const stale = await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/cards/${c.id}/move`,
      headers: { cookie },
      payload: { columnId: second.id, version: c.version },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: "CONFLICT" });

    const board = await readBoard(cookie, boardId);
    expect(board.columns[0]?.cards.map((card) => card.title)).toEqual([
      "C",
      "A",
      "B",
    ]);

    const columnMoved = await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/columns/${second.id}/move`,
      headers: { cookie },
      payload: { version: second.version, beforeColumnId: first.id },
    });
    expect(columnMoved.statusCode).toBe(200);
    const staleColumn = await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/columns/${second.id}/move`,
      headers: { cookie },
      payload: { version: second.version, afterColumnId: first.id },
    });
    expect(staleColumn.statusCode).toBe(409);
    const reordered = await readBoard(cookie, boardId);
    expect(reordered.columns.map((column) => column.name)).toEqual([
      "Second",
      "First",
    ]);
  }, 30000);

  it("rebalances when the fractional gap is exhausted", async () => {
    const { cookie } = await register(
      `rebalance-${crypto.randomUUID()}@flowboard.dev`,
    );
    const boardId = await setupBoard(cookie);
    const column = await createColumn(cookie, boardId, "Tight");
    const a = await createCard(cookie, boardId, column.id, "A");
    const b = await createCard(cookie, boardId, column.id, "B");
    const c = await createCard(cookie, boardId, column.id, "C");
    await db.update(cards).set({ order: 0.0000001 }).where(eq(cards.id, a.id));
    await db.update(cards).set({ order: 0.0000002 }).where(eq(cards.id, b.id));

    const moved = await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/cards/${c.id}/move`,
      headers: { cookie },
      payload: {
        columnId: column.id,
        version: c.version,
        afterCardId: a.id,
        beforeCardId: b.id,
      },
    });
    expect(moved.statusCode).toBe(200);
    const board = await readBoard(cookie, boardId);
    const ordered = board.columns[0]?.cards ?? [];
    expect(ordered.map((card) => card.title)).toEqual(["A", "C", "B"]);
    expect(ordered[0]?.order).toBe(1024);
    expect(ordered[2]?.order).toBe(2048);
    expect(ordered[1]?.order).toBeGreaterThan(1024);
    expect(ordered[1]?.order).toBeLessThan(2048);
  }, 30000);

  it("stores labels through the card_labels join table", async () => {
    const { cookie } = await register(
      `labels-${crypto.randomUUID()}@flowboard.dev`,
    );
    const boardId = await setupBoard(cookie);
    const column = await createColumn(cookie, boardId, "Labeled");
    await app.inject({
      method: "POST",
      url: `/boards/${boardId}/labels`,
      headers: { cookie },
      payload: { name: "Urgent", color: "#e5b4b4" },
    });
    const card = await createCard(cookie, boardId, column.id, "Tagged", [
      "Urgent",
    ]);
    expect(card.labels).toEqual(["Urgent"]);
    const links = await db
      .select()
      .from(cardLabels)
      .where(eq(cardLabels.cardId, card.id));
    expect(links).toHaveLength(1);

    const cleared = await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/cards/${card.id}`,
      headers: { cookie },
      payload: { labels: [] },
    });
    expect(cleared.statusCode).toBe(200);
    expect((cleared.json() as CardJson).labels).toEqual([]);
    expect(
      await db.select().from(cardLabels).where(eq(cardLabels.cardId, card.id)),
    ).toHaveLength(0);
  }, 30000);

  it("rotates a refresh token exactly once under concurrency", async () => {
    const { cookie } = await register(
      `refresh-${crypto.randomUUID()}@flowboard.dev`,
    );
    const refresh = cookie
      .split("; ")
      .find((value) => value.startsWith("refresh_token="));
    expect(refresh).toBeDefined();
    const attempts = await Promise.all([
      app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: refresh },
      }),
      app.inject({
        method: "POST",
        url: "/auth/refresh",
        headers: { cookie: refresh },
      }),
    ]);
    expect(attempts.map((attempt) => attempt.statusCode).sort()).toEqual([
      200, 401,
    ]);
  }, 30000);

  it("accepts an invitation exactly once under concurrency", async () => {
    const owner = await register(`owner-${crypto.randomUUID()}@flowboard.dev`);
    const boardId = await setupBoard(owner.cookie);
    const guestEmail = `guest-${crypto.randomUUID()}@flowboard.dev`;
    const invitation = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/invites`,
      headers: { cookie: owner.cookie },
      payload: { email: guestEmail, role: "editor" },
    });
    expect(invitation.statusCode).toBe(201);
    const token = (invitation.json() as { inviteUrl: string }).inviteUrl
      .split("/")
      .at(-1);
    const guest = await register(guestEmail);
    const attempts = await Promise.all([
      app.inject({
        method: "POST",
        url: `/invites/${token}/accept`,
        headers: { cookie: guest.cookie },
      }),
      app.inject({
        method: "POST",
        url: `/invites/${token}/accept`,
        headers: { cookie: guest.cookie },
      }),
    ]);
    expect(attempts.map((attempt) => attempt.statusCode).sort()).toEqual([
      200, 404,
    ]);
  }, 30000);

  it("rejects duplicate registration without partial data", async () => {
    const email = `dupe-${crypto.randomUUID()}@flowboard.dev`;
    await register(email);
    const again = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email, password: "safe-test-password" },
    });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: "CONFLICT" });
  }, 30000);

  it("rejects cross-site cookie mutations and reports health/readiness", async () => {
    const { cookie } = await register(
      `csrf-${crypto.randomUUID()}@flowboard.dev`,
    );
    const evil = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie, origin: "https://evil.example" },
      payload: { name: "CSRF board" },
    });
    expect(evil.statusCode).toBe(403);
    expect(evil.json()).toMatchObject({ code: "FORBIDDEN_ORIGIN" });

    const allowed = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie, origin: "http://localhost:3000" },
      payload: { name: "Same-site board" },
    });
    expect(allowed.statusCode).toBe(201);

    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.statusCode).toBe(200);
    expect(health.headers["x-request-id"]).toBeTruthy();
    expect(health.headers["x-content-type-options"]).toBe("nosniff");
    const ready = await app.inject({ method: "GET", url: "/ready" });
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toMatchObject({ status: "ready" });

    const emptyBody = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: { cookie, "content-type": "application/json" },
    });
    expect(emptyBody.statusCode).toBe(200);

    const missing = await app.inject({ method: "GET", url: "/nope" });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({
      code: "NOT_FOUND",
      requestId: expect.any(String),
    });
  }, 30000);
});
