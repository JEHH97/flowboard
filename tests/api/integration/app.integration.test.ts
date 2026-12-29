import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import argon2 from "argon2";
import { eq } from "drizzle-orm";
import { db } from "@api/platform/db/index";
import { users } from "@api/platform/db/schema";
import { buildApp } from "@api/app";
import { upsertDemoUser } from "@api/modules/demo/user";

const databaseReady = Boolean(process.env.DATABASE_URL);
const suite = databaseReady ? describe : describe.skip;

suite("API integration with PostgreSQL", () => {
  let app: FastifyInstance;
  let cookie = "";

  beforeAll(async () => {
    app = await buildApp();
  });
  afterAll(async () => {
    await app.close();
  });

  it("registers, creates a board, and enforces board roles", async () => {
    const identity = `member-${crypto.randomUUID()}@example.com`;
    const registration = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: identity,
        password: "safe-test-password",
        displayName: "Test Member",
      },
    });
    expect(registration.statusCode).toBe(201);
    const rawCookies = registration.headers["set-cookie"];
    cookie = (
      Array.isArray(rawCookies) ? rawCookies : rawCookies ? [rawCookies] : []
    )
      .map((value) => value.split(";")[0])
      .join("; ");

    const created = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie },
      payload: { name: "Integration board" },
    });
    expect(created.statusCode).toBe(201);
    const board = created.json() as { id: string };
    const read = await app.inject({
      method: "GET",
      url: `/boards/${board.id}`,
      headers: { cookie },
    });
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({
      name: "Integration board",
      role: "owner",
    });
    const liveTicket = await app.inject({
      method: "POST",
      url: `/boards/${board.id}/live-ticket`,
      headers: { cookie },
    });
    expect(liveTicket.statusCode).toBe(200);
    expect(liveTicket.headers["cache-control"]).toBe("no-store");
    expect(liveTicket.json()).toMatchObject({
      ticket: expect.any(String),
      expiresIn: 60,
    });
    const deniedTicket = await app.inject({
      method: "POST",
      url: `/boards/${crypto.randomUUID()}/live-ticket`,
      headers: { cookie },
    });
    expect(deniedTicket.statusCode).toBe(403);
    const owner = registration.json() as { id: string };
    const members = await app.inject({
      method: "GET",
      url: `/boards/${board.id}/members`,
      headers: { cookie },
    });
    expect(members.json().members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: owner.id, role: "owner" }),
      ]),
    );
    expect(members.json().invitations).toEqual([]);
    const label = await app.inject({
      method: "POST",
      url: `/boards/${board.id}/labels`,
      headers: { cookie },
      payload: { name: "Quality", color: "#427a60" },
    });
    expect(label.statusCode).toBe(201);
    const column = await app.inject({
      method: "POST",
      url: `/boards/${board.id}/columns`,
      headers: { cookie },
      payload: { name: "Review" },
    });
    const columnId = (column.json() as { id: string }).id;
    const createdCard = await app.inject({
      method: "POST",
      url: `/boards/${board.id}/cards`,
      headers: { cookie },
      payload: {
        title: "A card with details",
        description: "Details survive round trips",
        columnId,
        assigneeId: owner.id,
        labels: ["Quality"],
        dueDate: "2026-05-01T23:59:59.999Z",
      },
    });
    expect(createdCard.statusCode).toBe(201);
    const card = createdCard.json() as { id: string };
    const updatedCard = await app.inject({
      method: "PATCH",
      url: `/boards/${board.id}/cards/${card.id}`,
      headers: { cookie },
      payload: {
        description: "Updated details",
        assigneeId: null,
        dueDate: null,
      },
    });
    expect(updatedCard.json()).toMatchObject({
      description: "Updated details",
      assigneeId: null,
      dueDate: null,
      labels: ["Quality"],
    });

    const invalid = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie },
      payload: { name: "" },
    });
    expect(invalid.statusCode).toBe(400);

    const oldRefresh = cookie
      .split("; ")
      .find((value) => value.startsWith("refresh_token="));
    expect(oldRefresh).toBeDefined();
    const rotated = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: oldRefresh },
    });
    expect(rotated.statusCode).toBe(200);
    const newCookies = rotated.headers["set-cookie"];
    const newRefresh = (Array.isArray(newCookies) ? newCookies : [newCookies])
      .filter((value): value is string => Boolean(value))
      .map((value) => value.split(";")[0])
      .find((value) => value.startsWith("refresh_token="));
    expect(newRefresh).toBeDefined();
    expect(newRefresh).not.toBe(oldRefresh);
    const reused = await app.inject({
      method: "POST",
      url: "/auth/refresh",
      headers: { cookie: oldRefresh },
    });
    expect(reused.statusCode).toBe(401);

    // Rotation also revokes the previous access token: it is bound to
    // the refresh session that just died. Reuse of the rotated token
    // above revokes the whole family, so sign in again for the rest.
    const staleAccess = await app.inject({
      method: "GET",
      url: "/boards",
      headers: { cookie },
    });
    expect(staleAccess.statusCode).toBe(401);
    void newCookies;
    const relogin = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: identity, password: "safe-test-password" },
    });
    expect(relogin.statusCode).toBe(200);
    const rotatedCookie = (
      Array.isArray(relogin.headers["set-cookie"])
        ? relogin.headers["set-cookie"]
        : [relogin.headers["set-cookie"]]
    )
      .filter((value): value is string => Boolean(value))
      .map((value) => value.split(";")[0])
      .join("; ");

    const guestEmail = `guest-${crypto.randomUUID()}@example.com`;
    const invitation = await app.inject({
      method: "POST",
      url: `/boards/${board.id}/invites`,
      headers: { cookie: rotatedCookie },
      payload: { email: guestEmail, role: "viewer" },
    });
    expect(invitation.statusCode).toBe(201);
    const inviteUrl = (invitation.json() as { inviteUrl: string }).inviteUrl;
    const inviteToken = inviteUrl.split("/").at(-1);
    expect(inviteToken).toBeTruthy();
    const guestRegistration = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: guestEmail, password: "guest-test-password" },
    });
    const guestCookie = (
      Array.isArray(guestRegistration.headers["set-cookie"])
        ? guestRegistration.headers["set-cookie"]
        : [guestRegistration.headers["set-cookie"]]
    )
      .filter((value): value is string => Boolean(value))
      .map((value) => value.split(";")[0])
      .join("; ");
    const accepted = await app.inject({
      method: "POST",
      url: `/invites/${inviteToken}/accept`,
      headers: { cookie: guestCookie },
    });
    expect(accepted.statusCode).toBe(200);
    const guestRead = await app.inject({
      method: "GET",
      url: `/boards/${board.id}`,
      headers: { cookie: guestCookie },
    });
    expect(guestRead.json()).toMatchObject({ role: "viewer" });
    const viewerEdit = await app.inject({
      method: "PATCH",
      url: `/boards/${board.id}/cards/${card.id}`,
      headers: { cookie: guestCookie },
      payload: { title: "Unauthorized edit" },
    });
    expect(viewerEdit.statusCode).toBe(403);
    const denied = await app.inject({
      method: "POST",
      url: `/boards/${board.id}/columns`,
      headers: { cookie: guestCookie },
      payload: { name: "Should not be created" },
    });
    expect(denied.statusCode).toBe(403);
  }, 30000);

  it("keeps cards and columns scoped to their URL board", async () => {
    const register = async (email: string) => {
      const response = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: { email, password: "safe-test-password" },
      });
      expect(response.statusCode).toBe(201);
      const rawCookies = response.headers["set-cookie"];
      const authCookie = (
        Array.isArray(rawCookies) ? rawCookies : rawCookies ? [rawCookies] : []
      )
        .map((value) => value.split(";")[0])
        .join("; ");
      return {
        cookie: authCookie,
        userId: (response.json() as { id: string }).id,
      };
    };
    const createBoard = async (authCookie: string, name: string) => {
      const response = await app.inject({
        method: "POST",
        url: "/boards",
        headers: { cookie: authCookie },
        payload: { name },
      });
      expect(response.statusCode).toBe(201);
      return (response.json() as { id: string }).id;
    };
    const createColumn = async (
      authCookie: string,
      boardId: string,
      name: string,
    ) => {
      const response = await app.inject({
        method: "POST",
        url: `/boards/${boardId}/columns`,
        headers: { cookie: authCookie },
        payload: { name },
      });
      expect(response.statusCode).toBe(201);
      return (response.json() as { id: string }).id;
    };
    const createCard = async (
      authCookie: string,
      boardId: string,
      columnId: string,
      title: string,
    ) => {
      const response = await app.inject({
        method: "POST",
        url: `/boards/${boardId}/cards`,
        headers: { cookie: authCookie },
        payload: { title, columnId },
      });
      expect(response.statusCode).toBe(201);
      return (response.json() as { id: string }).id;
    };
    const owner = await register(`owner-${crypto.randomUUID()}@example.com`);
    const boardA = await createBoard(owner.cookie, "Board A");
    const boardB = await createBoard(owner.cookie, "Board B");
    const columnA = await createColumn(owner.cookie, boardA, "A column");
    const columnB = await createColumn(owner.cookie, boardB, "B column");
    const cardA = await createCard(owner.cookie, boardA, columnA, "Card A");
    const cardB = await createCard(owner.cookie, boardB, columnB, "Card B");
    const foreignColumnCardCreate = await app.inject({
      method: "POST",
      url: `/boards/${boardA}/cards`,
      headers: { cookie: owner.cookie },
      payload: { title: "Wrong board column", columnId: columnB },
    });
    expect(foreignColumnCardCreate.statusCode).toBe(404);

    const foreignCardMove = await app.inject({
      method: "PATCH",
      url: `/boards/${boardA}/cards/${cardB}/move`,
      headers: { cookie: owner.cookie },
      payload: { columnId: columnA, version: 1 },
    });
    expect(foreignCardMove.statusCode).toBe(404);
    const foreignColumnMove = await app.inject({
      method: "PATCH",
      url: `/boards/${boardA}/cards/${cardA}/move`,
      headers: { cookie: owner.cookie },
      payload: { columnId: columnB, version: 1 },
    });
    expect(foreignColumnMove.statusCode).toBe(404);

    const foreignUpdate = await app.inject({
      method: "PATCH",
      url: `/boards/${boardA}/cards/${cardB}`,
      headers: { cookie: owner.cookie },
      payload: { title: "Changed through the wrong board" },
    });
    expect(foreignUpdate.statusCode).toBe(404);
    const foreignDelete = await app.inject({
      method: "DELETE",
      url: `/boards/${boardA}/cards/${cardB}`,
      headers: { cookie: owner.cookie },
    });
    expect(foreignDelete.statusCode).toBe(404);
    const foreignColumnUpdate = await app.inject({
      method: "PATCH",
      url: `/boards/${boardA}/columns/${columnB}`,
      headers: { cookie: owner.cookie },
      payload: { name: "Changed through the wrong board" },
    });
    expect(foreignColumnUpdate.statusCode).toBe(404);
    const foreignColumnDelete = await app.inject({
      method: "DELETE",
      url: `/boards/${boardA}/columns/${columnB}`,
      headers: { cookie: owner.cookie },
    });
    expect(foreignColumnDelete.statusCode).toBe(404);

    const noRole = await register(
      `outsider-${crypto.randomUUID()}@example.com`,
    );
    const foreignAssigneeCardCreate = await app.inject({
      method: "POST",
      url: `/boards/${boardA}/cards`,
      headers: { cookie: owner.cookie },
      payload: {
        title: "Wrong board assignee",
        columnId: columnA,
        assigneeId: noRole.userId,
      },
    });
    expect(foreignAssigneeCardCreate.statusCode).toBe(404);
    const outsiderMove = await app.inject({
      method: "PATCH",
      url: `/boards/${boardA}/cards/${cardA}/move`,
      headers: { cookie: noRole.cookie },
      payload: { columnId: columnA, version: 1 },
    });
    expect(outsiderMove.statusCode).toBe(403);

    const viewerEmail = `viewer-${crypto.randomUUID()}@example.com`;
    const invite = await app.inject({
      method: "POST",
      url: `/boards/${boardA}/invites`,
      headers: { cookie: owner.cookie },
      payload: { email: viewerEmail, role: "viewer" },
    });
    expect(invite.statusCode).toBe(201);
    const viewer = await register(viewerEmail);
    const inviteUrl = (invite.json() as { inviteUrl: string }).inviteUrl;
    const accept = await app.inject({
      method: "POST",
      url: `/invites/${inviteUrl.split("/").at(-1)}/accept`,
      headers: { cookie: viewer.cookie },
    });
    expect(accept.statusCode).toBe(200);
    const viewerMove = await app.inject({
      method: "PATCH",
      url: `/boards/${boardA}/cards/${cardA}/move`,
      headers: { cookie: viewer.cookie },
      payload: { columnId: columnA, version: 1 },
    });
    expect(viewerMove.statusCode).toBe(403);

    const readBoard = async (boardId: string) => {
      const response = await app.inject({
        method: "GET",
        url: `/boards/${boardId}`,
        headers: { cookie: owner.cookie },
      });
      expect(response.statusCode).toBe(200);
      return response.json() as {
        columns: Array<{
          id: string;
          name: string;
          cards: Array<{ id: string; title: string; columnId: string }>;
        }>;
      };
    };
    const resultA = await readBoard(boardA);
    const resultB = await readBoard(boardB);
    expect(resultA.columns).toEqual([
      expect.objectContaining({
        id: columnA,
        cards: [expect.objectContaining({ id: cardA, title: "Card A" })],
      }),
    ]);
    expect(resultB.columns).toEqual([
      expect.objectContaining({
        id: columnB,
        cards: [expect.objectContaining({ id: cardB, title: "Card B" })],
      }),
    ]);
  }, 30000);

  it("updates a seeded user's password without creating a duplicate", async () => {
    const identity = `seed-${crypto.randomUUID()}@example.com`;
    try {
      const first = await upsertDemoUser(
        identity,
        "Seed Test User",
        "first-test-password",
      );
      const second = await upsertDemoUser(
        identity,
        "Seed Test User",
        "second-test-password",
      );
      expect(second.id).toBe(first.id);
      expect(
        await argon2.verify(second.passwordHash!, "first-test-password"),
      ).toBe(false);
      expect(
        await argon2.verify(second.passwordHash!, "second-test-password"),
      ).toBe(true);
    } finally {
      await db.delete(users).where(eq(users.email, identity));
    }
  }, 30000);
});
