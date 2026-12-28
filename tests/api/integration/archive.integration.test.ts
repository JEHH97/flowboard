import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { buildApp } from "@api/app";
import { db } from "@api/platform/db/index";
import {
  boardActivity,
  cardComments,
  cards,
  checklistItems,
} from "@api/platform/db/schema";

const suite = process.env.DATABASE_URL ? describe : describe.skip;

interface CardBody {
  id: string;
  columnId: string;
  title: string;
  order: number;
  version: number;
  labels: string[];
  commentCount: number;
  checklistDone: number;
  checklistTotal: number;
}
interface ColumnBody {
  id: string;
  name: string;
  order: number;
  version: number;
  cards: CardBody[];
}
interface ArchivedBody {
  cards: Array<
    CardBody & {
      columnName: string;
      archivedAt: string;
      archivedByName: string | null;
    }
  >;
  columns: Array<{
    id: string;
    name: string;
    archivedAt: string;
    archivedByName: string | null;
    cards: Array<CardBody & { archivedAt: string | null }>;
  }>;
}

suite("archive / trash (phase 3d)", () => {
  let app: FastifyInstance;
  let owner: User;
  let editor: User;
  let viewer: User;
  let outsider: User;

  beforeAll(async () => {
    app = await buildApp();
    owner = await register("Archive Owner");
    editor = await register("Archive Editor");
    viewer = await register("Archive Viewer");
    outsider = await register("Archive Outsider");
  });
  afterAll(async () => {
    await app.close();
  });

  function cookieHeader(headers: Record<string, unknown>): string {
    const raw = headers["set-cookie"];
    return (Array.isArray(raw) ? raw : raw ? [raw] : [])
      .map((value) => String(value).split(";")[0])
      .join("; ");
  }

  async function register(displayName: string) {
    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {
        email: `archive-${crypto.randomUUID()}@flowboard.dev`,
        password: "safe-test-password",
        displayName,
      },
    });
    expect(response.statusCode).toBe(201);
    const body = response.json() as { id: string; email: string };
    return { ...body, cookie: cookieHeader(response.headers) };
  }
  type User = Awaited<ReturnType<typeof register>>;

  async function invite(
    boardId: string,
    guest: User,
    role: "editor" | "viewer",
  ) {
    const response = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/invites`,
      headers: { cookie: owner.cookie },
      payload: { email: guest.email, role },
    });
    const token = (response.json() as { inviteUrl: string }).inviteUrl.split(
      "/invite/",
    )[1];
    const accepted = await app.inject({
      method: "POST",
      url: `/invites/${token}/accept`,
      headers: { cookie: guest.cookie },
      payload: {},
    });
    expect(accepted.statusCode).toBe(200);
  }

  async function setupBoard() {
    const board = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie: owner.cookie },
      payload: { name: "Archive board" },
    });
    const boardId = (board.json() as { id: string }).id;
    await invite(boardId, editor, "editor");
    await invite(boardId, viewer, "viewer");
    const columnIds: string[] = [];
    for (const name of ["To do", "Doing", "Done"]) {
      const column = await app.inject({
        method: "POST",
        url: `/boards/${boardId}/columns`,
        headers: { cookie: owner.cookie },
        payload: { name },
      });
      columnIds.push((column.json() as { id: string }).id);
    }
    return { boardId, columnIds };
  }

  async function addCard(
    boardId: string,
    columnId: string,
    title: string,
    labels: string[] = [],
  ): Promise<CardBody> {
    const response = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie: owner.cookie },
      payload: { title, columnId, labels },
    });
    expect(response.statusCode).toBe(201);
    return response.json() as CardBody;
  }

  const act = (
    user: User,
    method: "POST" | "DELETE" | "PATCH" | "GET",
    url: string,
    payload?: Record<string, unknown>,
  ) =>
    app.inject({
      method,
      url,
      headers: { cookie: user.cookie },
      ...(payload ? { payload } : {}),
    });

  const archiveCard = (user: User, boardId: string, cardId: string) =>
    act(user, "POST", `/boards/${boardId}/cards/${cardId}/archive`, {});
  const restoreCard = (user: User, boardId: string, cardId: string) =>
    act(user, "POST", `/boards/${boardId}/cards/${cardId}/restore`, {});
  const archiveColumn = (user: User, boardId: string, columnId: string) =>
    act(user, "POST", `/boards/${boardId}/columns/${columnId}/archive`, {});
  const restoreColumn = (user: User, boardId: string, columnId: string) =>
    act(user, "POST", `/boards/${boardId}/columns/${columnId}/restore`, {});

  async function snapshot(user: User, boardId: string) {
    const response = await act(user, "GET", `/boards/${boardId}`);
    expect(response.statusCode).toBe(200);
    return response.json() as { columns: ColumnBody[] };
  }
  async function archived(user: User, boardId: string) {
    const response = await act(user, "GET", `/boards/${boardId}/archived`);
    expect(response.statusCode).toBe(200);
    return response.json() as ArchivedBody;
  }
  async function activityActions(boardId: string) {
    const response = await act(
      owner,
      "GET",
      `/boards/${boardId}/activity?limit=100`,
    );
    return (
      response.json() as {
        items: Array<{ action: string; metadata: Record<string, unknown> }>;
      }
    ).items;
  }

  it("archives a card out of the snapshot and restores its exact slot", async () => {
    const { boardId, columnIds } = await setupBoard();
    const columnId = columnIds[0] as string;
    const first = await addCard(boardId, columnId, "First");
    const middle = await addCard(boardId, columnId, "Middle");
    const last = await addCard(boardId, columnId, "Last");

    // Direct permanent deletion of an active card is refused.
    const directDelete = await act(
      owner,
      "DELETE",
      `/boards/${boardId}/cards/${middle.id}`,
    );
    expect(directDelete.statusCode).toBe(409);
    expect(directDelete.json()).toMatchObject({ code: "CONFLICT" });
    expect(directDelete.json().error).toMatch(
      /Archive the card before deleting it permanently/,
    );

    // Viewers list the trash but cannot archive.
    expect((await archiveCard(viewer, boardId, middle.id)).statusCode).toBe(
      403,
    );
    expect((await archived(viewer, boardId)).cards).toHaveLength(0);
    expect(
      (await act(outsider, "GET", `/boards/${boardId}/archived`)).statusCode,
    ).toBe(403);

    const archivedResponse = await archiveCard(editor, boardId, middle.id);
    expect(archivedResponse.statusCode).toBe(200);
    // Archiving twice is a consistent 409, not a duplicate entry.
    expect((await archiveCard(owner, boardId, middle.id)).statusCode).toBe(409);

    const board = await snapshot(owner, boardId);
    expect(board.columns[0]?.cards.map((card) => card.id)).toEqual([
      first.id,
      last.id,
    ]);
    const trash = await archived(viewer, boardId);
    expect(trash.cards).toHaveLength(1);
    expect(trash.cards[0]).toMatchObject({
      id: middle.id,
      title: "Middle",
      columnName: "To do",
      archivedByName: "Archive Editor",
    });
    expect(trash.cards[0]?.archivedAt).toBeTruthy();

    // New work appends after the active tail; restore still lands
    // the card back between its original neighbours.
    const appended = await addCard(boardId, columnId, "Appended");
    expect((await restoreCard(viewer, boardId, middle.id)).statusCode).toBe(
      403,
    );
    const restored = await restoreCard(editor, boardId, middle.id);
    expect(restored.statusCode).toBe(200);
    expect((restored.json() as CardBody).order).toBe(middle.order);
    const after = await snapshot(owner, boardId);
    expect(after.columns[0]?.cards.map((card) => card.id)).toEqual([
      first.id,
      middle.id,
      last.id,
      appended.id,
    ]);
    expect((await archived(owner, boardId)).cards).toHaveLength(0);
    // Restoring an active card is a 409 too.
    expect((await restoreCard(owner, boardId, middle.id)).statusCode).toBe(409);

    const actions = await activityActions(boardId);
    expect(actions.map((item) => item.action)).toContain("card.archived");
    expect(actions.map((item) => item.action)).toContain("card.restored");
    expect(
      actions.find((item) => item.action === "card.archived")?.metadata,
    ).toMatchObject({ title: "Middle", columnName: "To do" });
  });

  it("absorbs restore order collisions, including an exhausted gap", async () => {
    const { boardId, columnIds } = await setupBoard();
    const columnId = columnIds[0] as string;
    const first = await addCard(boardId, columnId, "First");
    const tail = await addCard(boardId, columnId, "Tail");
    await archiveCard(owner, boardId, tail.id);
    // Appending reuses the vacated tail order: exact collision.
    const newcomer = await addCard(boardId, columnId, "Newcomer");
    expect(newcomer.order).toBe(tail.order);
    const restored = await restoreCard(owner, boardId, tail.id);
    expect(restored.statusCode).toBe(200);
    expect((restored.json() as CardBody).order).toBeGreaterThan(tail.order);
    let board = await snapshot(owner, boardId);
    expect(board.columns[0]?.cards.map((card) => card.id)).toEqual([
      first.id,
      newcomer.id,
      tail.id,
    ]);

    // Exhausted gap: squeeze a sibling against the collision point
    // directly in the DB, then restore must rebalance the column.
    await archiveCard(owner, boardId, tail.id);
    await db
      .update(cards)
      .set({ order: newcomer.order + 1e-7 })
      .where(eq(cards.id, first.id));
    await db
      .update(cards)
      .set({ order: newcomer.order })
      .where(eq(cards.id, tail.id));
    const rebalanced = await restoreCard(owner, boardId, tail.id);
    expect(rebalanced.statusCode).toBe(200);
    board = await snapshot(owner, boardId);
    const orders = board.columns[0]?.cards.map((card) => card.order) ?? [];
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
    expect(new Set(orders).size).toBe(orders.length);
    expect(board.columns[0]?.cards.map((card) => card.id)).toContain(tail.id);
  });

  it("keeps archived cards read-only but readable", async () => {
    const { boardId, columnIds } = await setupBoard();
    const columnId = columnIds[0] as string;
    const card = await addCard(boardId, columnId, "Frozen");
    const comment = await act(
      owner,
      "POST",
      `/boards/${boardId}/cards/${card.id}/comments`,
      { body: "Before archiving" },
    );
    expect(comment.statusCode).toBe(201);
    const item = await act(
      owner,
      "POST",
      `/boards/${boardId}/cards/${card.id}/checklist`,
      { title: "Step one" },
    );
    expect(item.statusCode).toBe(201);
    await archiveCard(owner, boardId, card.id);

    const edit = await act(
      owner,
      "PATCH",
      `/boards/${boardId}/cards/${card.id}`,
      {
        title: "Nope",
      },
    );
    expect(edit.statusCode).toBe(409);
    const move = await act(
      owner,
      "PATCH",
      `/boards/${boardId}/cards/${card.id}/move`,
      { columnId: columnIds[1], version: card.version + 1 },
    );
    expect(move.statusCode).toBe(409);
    const newComment = await act(
      viewer,
      "POST",
      `/boards/${boardId}/cards/${card.id}/comments`,
      { body: "Still there?" },
    );
    expect(newComment.statusCode).toBe(409);
    const newItem = await act(
      owner,
      "POST",
      `/boards/${boardId}/cards/${card.id}/checklist`,
      { title: "Nope" },
    );
    expect(newItem.statusCode).toBe(409);

    // Reads keep working for every role.
    const comments = await act(
      viewer,
      "GET",
      `/boards/${boardId}/cards/${card.id}/comments`,
    );
    expect(comments.statusCode).toBe(200);
    expect(comments.json().items).toHaveLength(1);
    const checklist = await act(
      viewer,
      "GET",
      `/boards/${boardId}/cards/${card.id}/checklist`,
    );
    expect(checklist.statusCode).toBe(200);
    expect(checklist.json()).toMatchObject({ checklistTotal: 1 });

    await restoreCard(owner, boardId, card.id);
    const commentAfter = await act(
      viewer,
      "POST",
      `/boards/${boardId}/cards/${card.id}/comments`,
      { body: "Back again" },
    );
    expect(commentAfter.statusCode).toBe(201);
  });

  it("archives a column with its cards and restores it as it left", async () => {
    const { boardId, columnIds } = await setupBoard();
    const doingId = columnIds[1] as string;
    const kept = await addCard(boardId, doingId, "Kept");
    const individually = await addCard(boardId, doingId, "Individually");
    await archiveCard(owner, boardId, individually.id);

    const directDelete = await act(
      owner,
      "DELETE",
      `/boards/${boardId}/columns/${doingId}`,
    );
    expect(directDelete.statusCode).toBe(409);
    expect((await archiveColumn(viewer, boardId, doingId)).statusCode).toBe(
      403,
    );
    expect((await archiveColumn(editor, boardId, doingId)).statusCode).toBe(
      200,
    );
    expect((await archiveColumn(owner, boardId, doingId)).statusCode).toBe(409);

    const board = await snapshot(owner, boardId);
    expect(board.columns.map((column) => column.name)).toEqual([
      "To do",
      "Done",
    ]);
    const trash = await archived(viewer, boardId);
    // The individually archived card is listed with its column, not
    // as a standalone card.
    expect(trash.cards).toHaveLength(0);
    expect(trash.columns).toHaveLength(1);
    expect(trash.columns[0]?.name).toBe("Doing");
    expect(trash.columns[0]?.archivedByName).toBe("Archive Editor");
    expect(trash.columns[0]?.cards.map((card) => card.id)).toEqual([
      kept.id,
      individually.id,
    ]);
    expect(trash.columns[0]?.cards[1]?.archivedAt).toBeTruthy();

    // Archived column is read-only: no new cards, no rename/move,
    // and its cards cannot be restored individually first.
    expect(
      (
        await act(owner, "POST", `/boards/${boardId}/cards`, {
          title: "Nope",
          columnId: doingId,
          labels: [],
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await act(owner, "PATCH", `/boards/${boardId}/columns/${doingId}`, {
          name: "Nope",
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (await restoreCard(owner, boardId, individually.id)).statusCode,
    ).toBe(409);
    expect((await restoreCard(owner, boardId, kept.id)).statusCode).toBe(409);

    expect((await restoreColumn(viewer, boardId, doingId)).statusCode).toBe(
      403,
    );
    const restored = await restoreColumn(editor, boardId, doingId);
    expect(restored.statusCode).toBe(200);
    const after = await snapshot(owner, boardId);
    expect(after.columns.map((column) => column.name)).toEqual([
      "To do",
      "Doing",
      "Done",
    ]);
    // Exactly as it left: kept card back, individually archived
    // card still in the trash.
    expect(after.columns[1]?.cards.map((card) => card.id)).toEqual([kept.id]);
    const trashAfter = await archived(owner, boardId);
    expect(trashAfter.columns).toHaveLength(0);
    expect(trashAfter.cards.map((card) => card.id)).toEqual([individually.id]);

    const actions = await activityActions(boardId);
    expect(actions.map((item) => item.action)).toContain("column.archived");
    expect(actions.map((item) => item.action)).toContain("column.restored");
    expect(
      actions.find((item) => item.action === "column.archived")?.metadata,
    ).toMatchObject({ name: "Doing", cardCount: 1 });
  });

  it("restores a column after a colliding newcomer column", async () => {
    const { boardId, columnIds } = await setupBoard();
    const doneId = columnIds[2] as string;
    await archiveColumn(owner, boardId, doneId);
    const created = await act(owner, "POST", `/boards/${boardId}/columns`, {
      name: "Review",
    });
    expect(created.statusCode).toBe(201);
    const restored = await restoreColumn(owner, boardId, doneId);
    expect(restored.statusCode).toBe(200);
    const board = await snapshot(owner, boardId);
    expect(board.columns.map((column) => column.name)).toEqual([
      "To do",
      "Doing",
      "Review",
      "Done",
    ]);
  });

  it("permanently deletes only from the trash, cascading content", async () => {
    const { boardId, columnIds } = await setupBoard();
    const columnId = columnIds[0] as string;
    await act(owner, "POST", `/boards/${boardId}/labels`, {
      name: "Bug",
      color: "#d64545",
    });
    const card = await addCard(boardId, columnId, "Doomed", ["Bug"]);
    await act(owner, "POST", `/boards/${boardId}/cards/${card.id}/comments`, {
      body: "Last words",
    });
    await act(owner, "POST", `/boards/${boardId}/cards/${card.id}/checklist`, {
      title: "Final step",
    });
    await archiveCard(owner, boardId, card.id);

    expect(
      (await act(viewer, "DELETE", `/boards/${boardId}/cards/${card.id}`))
        .statusCode,
    ).toBe(403);
    const deleted = await act(
      editor,
      "DELETE",
      `/boards/${boardId}/cards/${card.id}`,
    );
    expect(deleted.statusCode).toBe(204);
    expect(
      await db.select().from(cards).where(eq(cards.id, card.id)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(cardComments)
        .where(eq(cardComments.cardId, card.id)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(checklistItems)
        .where(eq(checklistItems.cardId, card.id)),
    ).toHaveLength(0);
    // Activity survives with the permanent-deletion snapshot.
    const history = await db
      .select()
      .from(boardActivity)
      .where(eq(boardActivity.entityId, card.id));
    const deletion = history.find((row) => row.action === "card.deleted");
    expect(deletion?.metadata).toMatchObject({
      title: "Doomed",
      permanent: true,
      commentCount: 1,
      checklistTotal: 1,
    });
    expect((await archived(owner, boardId)).cards).toHaveLength(0);

    // Column permanent deletion cascades its cards too.
    const doingId = columnIds[1] as string;
    const inside = await addCard(boardId, doingId, "Inside");
    await archiveColumn(owner, boardId, doingId);
    const columnDeleted = await act(
      owner,
      "DELETE",
      `/boards/${boardId}/columns/${doingId}`,
    );
    expect(columnDeleted.statusCode).toBe(204);
    expect(
      await db.select().from(cards).where(eq(cards.id, inside.id)),
    ).toHaveLength(0);
    const actions = await activityActions(boardId);
    expect(
      actions.find((item) => item.action === "column.deleted")?.metadata,
    ).toMatchObject({ name: "Doing", permanent: true, cardCount: 1 });
  });
});
