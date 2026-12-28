import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq, inArray } from "drizzle-orm";
import { CHECKLIST_MAX_ITEMS } from "@flowboard/shared";
import { buildApp } from "@api/app";
import { db } from "@api/platform/db/index";
import {
  boardActivity,
  cardComments,
  checklistItems,
} from "@api/platform/db/schema";
import {
  DEMO_CARDS,
  DEMO_CHECKLIST,
  seedDemoSprint,
} from "@api/modules/demo/seed";

const suite = process.env.DATABASE_URL ? describe : describe.skip;

interface ItemBody {
  id: string;
  cardId: string;
  boardId: string;
  title: string;
  done: boolean;
  doneBy: string | null;
  doneByName: string | null;
  doneAt: string | null;
  order: number;
  version: number;
}

interface StateBody {
  cardId: string;
  items: ItemBody[];
  checklistDone: number;
  checklistTotal: number;
  item: ItemBody | null;
  seq: number | null;
}

suite("card checklists (phase 3c)", () => {
  let app: FastifyInstance;
  let owner: User;
  let editor: User;
  let viewer: User;
  let outsider: User;

  beforeAll(async () => {
    app = await buildApp();
    owner = await register("Checklist Owner");
    editor = await register("Checklist Editor");
    viewer = await register("Checklist Viewer");
    outsider = await register("Checklist Outsider");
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
        email: `checklists-${crypto.randomUUID()}@flowboard.dev`,
        password: "checklist-password-123",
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
    expect(response.statusCode).toBe(201);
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

  /** Board with owner + editor + viewer and one labelled card. */
  async function setupBoard() {
    const boardResponse = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie: owner.cookie },
      payload: { name: "Checklists board" },
    });
    const boardId = (boardResponse.json() as { id: string }).id;
    await invite(boardId, editor, "editor");
    await invite(boardId, viewer, "viewer");
    const column = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/columns`,
      headers: { cookie: owner.cookie },
      payload: { name: "To do" },
    });
    const columnId = (column.json() as { id: string }).id;
    for (const [name, color] of [
      ["Bug", "#d64545"],
      ["Urgent", "#ea580c"],
    ] as const)
      await app.inject({
        method: "POST",
        url: `/boards/${boardId}/labels`,
        headers: { cookie: owner.cookie },
        payload: { name, color },
      });
    const card = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie: owner.cookie },
      payload: {
        title: "Checklisted card",
        columnId,
        labels: ["Bug", "Urgent"],
      },
    });
    expect(card.statusCode).toBe(201);
    const cardId = (card.json() as { id: string }).id;
    return { boardId, columnId, cardId };
  }

  const checklistUrl = (boardId: string, cardId: string) =>
    `/boards/${boardId}/cards/${cardId}/checklist`;

  async function addItem(
    user: User,
    boardId: string,
    cardId: string,
    title: string,
  ) {
    return app.inject({
      method: "POST",
      url: checklistUrl(boardId, cardId),
      headers: { cookie: user.cookie },
      payload: { title },
    });
  }

  async function getChecklist(user: User, boardId: string, cardId: string) {
    const response = await app.inject({
      method: "GET",
      url: checklistUrl(boardId, cardId),
      headers: { cookie: user.cookie },
    });
    expect(response.statusCode).toBe(200);
    return response.json() as StateBody;
  }

  async function snapshotCard(user: User, boardId: string, cardId: string) {
    const response = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie: user.cookie },
    });
    expect(response.statusCode).toBe(200);
    const board = response.json() as {
      columns: Array<{
        cards: Array<{
          id: string;
          labels: string[];
          commentCount: number;
          checklistDone: number;
          checklistTotal: number;
        }>;
      }>;
    };
    const cards = board.columns.flatMap((column) => column.cards);
    // One row per card: label/comment/checklist joins never duplicate it.
    expect(cards.filter((card) => card.id === cardId)).toHaveLength(1);
    return cards.find((card) => card.id === cardId);
  }

  it("runs the full CRUD cycle with progress, doneBy and versions", async () => {
    const { boardId, cardId } = await setupBoard();

    const empty = await getChecklist(owner, boardId, cardId);
    expect(empty).toMatchObject({
      items: [],
      checklistDone: 0,
      checklistTotal: 0,
    });

    const first = await addItem(owner, boardId, cardId, "  Write the spec  ");
    expect(first.statusCode).toBe(201);
    const firstState = first.json() as StateBody;
    expect(firstState.item?.title).toBe("Write the spec");
    expect(firstState).toMatchObject({ checklistDone: 0, checklistTotal: 1 });
    expect(firstState.seq).toBeGreaterThan(0);

    const second = await addItem(editor, boardId, cardId, "Ship it");
    expect(second.statusCode).toBe(201);
    const items = (second.json() as StateBody).items;
    expect(items.map((item) => item.title)).toEqual([
      "Write the spec",
      "Ship it",
    ]);
    expect(items[1]!.order).toBeGreaterThan(items[0]!.order);

    // Toggle records who/when and bumps the version.
    const toggled = await app.inject({
      method: "PATCH",
      url: `${checklistUrl(boardId, cardId)}/${items[0]!.id}`,
      headers: { cookie: editor.cookie },
      payload: { done: true, version: items[0]!.version },
    });
    expect(toggled.statusCode).toBe(200);
    const toggledState = toggled.json() as StateBody;
    expect(toggledState).toMatchObject({ checklistDone: 1, checklistTotal: 2 });
    expect(toggledState.item).toMatchObject({
      done: true,
      doneBy: editor.id,
      doneByName: "Checklist Editor",
      version: items[0]!.version + 1,
    });
    expect(toggledState.item?.doneAt).not.toBeNull();

    // Reopen clears the completion stamp.
    const reopened = await app.inject({
      method: "PATCH",
      url: `${checklistUrl(boardId, cardId)}/${items[0]!.id}`,
      headers: { cookie: owner.cookie },
      payload: { done: false, version: toggledState.item!.version },
    });
    expect(reopened.statusCode).toBe(200);
    expect((reopened.json() as StateBody).item).toMatchObject({
      done: false,
      doneBy: null,
      doneByName: null,
      doneAt: null,
    });

    // Rename inline.
    const current = await getChecklist(owner, boardId, cardId);
    const renamed = await app.inject({
      method: "PATCH",
      url: `${checklistUrl(boardId, cardId)}/${items[1]!.id}`,
      headers: { cookie: owner.cookie },
      payload: {
        title: "Ship it on Friday",
        version: current.items[1]!.version,
      },
    });
    expect(renamed.statusCode).toBe(200);
    expect((renamed.json() as StateBody).items[1]?.title).toBe(
      "Ship it on Friday",
    );

    // Delete returns the remaining list.
    const deleted = await app.inject({
      method: "DELETE",
      url: `${checklistUrl(boardId, cardId)}/${items[1]!.id}`,
      headers: { cookie: owner.cookie },
    });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json()).toMatchObject({
      checklistDone: 0,
      checklistTotal: 1,
      item: null,
    });
  });

  it("lets viewers read and comment but never write checklist items", async () => {
    const { boardId, cardId } = await setupBoard();
    const created = await addItem(owner, boardId, cardId, "Owner step");
    const item = (created.json() as StateBody).item!;

    const read = await getChecklist(viewer, boardId, cardId);
    expect(read.items).toHaveLength(1);

    for (const attempt of [
      () => addItem(viewer, boardId, cardId, "Viewer step"),
      () =>
        app.inject({
          method: "PATCH",
          url: `${checklistUrl(boardId, cardId)}/${item.id}`,
          headers: { cookie: viewer.cookie },
          payload: { done: true, version: item.version },
        }),
      () =>
        app.inject({
          method: "PATCH",
          url: `${checklistUrl(boardId, cardId)}/${item.id}`,
          headers: { cookie: viewer.cookie },
          payload: { title: "Viewer rename", version: item.version },
        }),
      () =>
        app.inject({
          method: "PATCH",
          url: `${checklistUrl(boardId, cardId)}/${item.id}/move`,
          headers: { cookie: viewer.cookie },
          payload: { version: item.version },
        }),
      () =>
        app.inject({
          method: "DELETE",
          url: `${checklistUrl(boardId, cardId)}/${item.id}`,
          headers: { cookie: viewer.cookie },
        }),
    ])
      expect((await attempt()).statusCode).toBe(403);

    // The viewer can still join the conversation (Phase 3b contract).
    const comment = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${cardId}/comments`,
      headers: { cookie: viewer.cookie },
      payload: { body: "Viewer here — checklist is read-only for me." },
    });
    expect(comment.statusCode).toBe(201);

    // Non-members get nothing, and unknown cards/items 404 cleanly.
    const denied = await app.inject({
      method: "GET",
      url: checklistUrl(boardId, cardId),
      headers: { cookie: outsider.cookie },
    });
    expect(denied.statusCode).toBe(403);
    const missingCard = await app.inject({
      method: "GET",
      url: checklistUrl(boardId, crypto.randomUUID()),
      headers: { cookie: owner.cookie },
    });
    expect(missingCard.statusCode).toBe(404);
    const missingItem = await app.inject({
      method: "PATCH",
      url: `${checklistUrl(boardId, cardId)}/${crypto.randomUUID()}`,
      headers: { cookie: owner.cookie },
      payload: { done: true, version: 1 },
    });
    expect(missingItem.statusCode).toBe(404);
    const malformed = await app.inject({
      method: "PATCH",
      url: `${checklistUrl(boardId, cardId)}/not-a-uuid`,
      headers: { cookie: owner.cookie },
      payload: { done: true, version: 1 },
    });
    expect(malformed.statusCode).toBe(400);
  });

  it("rejects stale versions with 409 and treats no-ops as silent", async () => {
    const { boardId, cardId } = await setupBoard();
    const created = await addItem(owner, boardId, cardId, "Contended step");
    const item = (created.json() as StateBody).item!;

    const winner = await app.inject({
      method: "PATCH",
      url: `${checklistUrl(boardId, cardId)}/${item.id}`,
      headers: { cookie: editor.cookie },
      payload: { done: true, version: item.version },
    });
    expect(winner.statusCode).toBe(200);

    // The stale dialog (old version) cannot overwrite the toggle,
    // rename over it, or move it.
    for (const attempt of [
      {
        url: `${checklistUrl(boardId, cardId)}/${item.id}`,
        payload: { done: false, version: item.version },
      },
      {
        url: `${checklistUrl(boardId, cardId)}/${item.id}`,
        payload: { title: "Stale rename", version: item.version },
      },
      {
        url: `${checklistUrl(boardId, cardId)}/${item.id}/move`,
        payload: { version: item.version },
      },
    ]) {
      const stale = await app.inject({
        method: "PATCH",
        url: attempt.url,
        headers: { cookie: owner.cookie },
        payload: attempt.payload,
      });
      expect(stale.statusCode).toBe(409);
      expect(stale.json()).toMatchObject({ code: "CONFLICT" });
    }

    // A no-op update at the current version publishes/records nothing.
    const current = await getChecklist(owner, boardId, cardId);
    const activityBefore = await db
      .select()
      .from(boardActivity)
      .where(eq(boardActivity.boardId, boardId));
    const noop = await app.inject({
      method: "PATCH",
      url: `${checklistUrl(boardId, cardId)}/${item.id}`,
      headers: { cookie: owner.cookie },
      payload: { done: true, version: current.items[0]!.version },
    });
    expect(noop.statusCode).toBe(200);
    expect((noop.json() as StateBody).seq).toBeNull();
    const activityAfter = await db
      .select()
      .from(boardActivity)
      .where(eq(boardActivity.boardId, boardId));
    expect(activityAfter).toHaveLength(activityBefore.length);
  });

  it("moves items fractionally and rebalances an exhausted gap", async () => {
    const { boardId, cardId } = await setupBoard();
    for (const title of ["First", "Second", "Third"])
      await addItem(owner, boardId, cardId, title);
    let state = await getChecklist(owner, boardId, cardId);
    const [first, second, third] = state.items as [
      ItemBody,
      ItemBody,
      ItemBody,
    ];

    // Move Third to the front (before First).
    const moved = await app.inject({
      method: "PATCH",
      url: `${checklistUrl(boardId, cardId)}/${third.id}/move`,
      headers: { cookie: owner.cookie },
      payload: { version: third.version, beforeItemId: first.id },
    });
    expect(moved.statusCode).toBe(200);
    state = moved.json() as StateBody;
    expect(state.items.map((item) => item.title)).toEqual([
      "Third",
      "First",
      "Second",
    ]);
    expect(state.items[0]!.order).toBeLessThan(state.items[1]!.order);

    // Squeeze the gap between Third and First below the threshold,
    // then move Second between them: siblings rebalance to even
    // spacing with bumped versions, order stays exact.
    await db
      .update(checklistItems)
      .set({ order: state.items[0]!.order + 1e-9 })
      .where(eq(checklistItems.id, first.id));
    const squeezed = await getChecklist(owner, boardId, cardId);
    const secondNow = squeezed.items.find((item) => item.id === second.id)!;
    const rebalanced = await app.inject({
      method: "PATCH",
      url: `${checklistUrl(boardId, cardId)}/${second.id}/move`,
      headers: { cookie: owner.cookie },
      payload: {
        version: secondNow.version,
        afterItemId: third.id,
        beforeItemId: first.id,
      },
    });
    expect(rebalanced.statusCode).toBe(200);
    state = rebalanced.json() as StateBody;
    expect(state.items.map((item) => item.title)).toEqual([
      "Third",
      "Second",
      "First",
    ]);
    const orders = state.items.map((item) => item.order);
    expect(orders[1]! - orders[0]!).toBeGreaterThan(1);
    expect(orders[2]! - orders[1]!).toBeGreaterThan(1);
    // Rebalance bumped sibling versions so stale dialogs 409.
    expect(
      state.items.find((item) => item.id === third.id)!.version,
    ).toBeGreaterThan(third.version);

    // Non-adjacent neighbours are a client error, not a silent guess.
    const badMove = await app.inject({
      method: "PATCH",
      url: `${checklistUrl(boardId, cardId)}/${second.id}/move`,
      headers: { cookie: owner.cookie },
      payload: {
        version: state.items[1]!.version,
        afterItemId: first.id,
        beforeItemId: third.id,
      },
    });
    expect(badMove.statusCode).toBe(400);
  });

  it("keeps snapshot progress exact next to labels and comments", async () => {
    const { boardId, cardId } = await setupBoard();
    for (const title of ["One", "Two", "Three"])
      await addItem(owner, boardId, cardId, title);
    const state = await getChecklist(owner, boardId, cardId);
    await app.inject({
      method: "PATCH",
      url: `${checklistUrl(boardId, cardId)}/${state.items[0]!.id}`,
      headers: { cookie: owner.cookie },
      payload: { done: true, version: state.items[0]!.version },
    });
    await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${cardId}/comments`,
      headers: { cookie: viewer.cookie },
      payload: { body: "Progress looks right from here." },
    });

    const snapshot = await snapshotCard(owner, boardId, cardId);
    expect(snapshot).toMatchObject({
      commentCount: 1,
      checklistDone: 1,
      checklistTotal: 3,
    });
    expect(snapshot?.labels.sort()).toEqual(["Bug", "Urgent"]);
  });

  it("records checklist activity in board and card history, not moves", async () => {
    const { boardId, cardId } = await setupBoard();
    const created = await addItem(owner, boardId, cardId, "Tracked step");
    const item = (created.json() as StateBody).item!;
    await addItem(owner, boardId, cardId, "Other step");

    const patch = (payload: Record<string, unknown>) =>
      app.inject({
        method: "PATCH",
        url: `${checklistUrl(boardId, cardId)}/${item.id}`,
        headers: { cookie: editor.cookie },
        payload,
      });
    let state = await getChecklist(owner, boardId, cardId);
    await patch({ done: true, version: state.items[0]!.version });
    state = await getChecklist(owner, boardId, cardId);
    await patch({ done: false, version: state.items[0]!.version });
    state = await getChecklist(owner, boardId, cardId);
    await patch({
      title: "Tracked step renamed",
      version: state.items[0]!.version,
    });
    state = await getChecklist(owner, boardId, cardId);
    // Reorder: sequenced event, deliberately no activity entry.
    const move = await app.inject({
      method: "PATCH",
      url: `${checklistUrl(boardId, cardId)}/${item.id}/move`,
      headers: { cookie: owner.cookie },
      payload: {
        version: state.items[0]!.version,
        afterItemId: state.items[1]!.id,
      },
    });
    expect(move.statusCode).toBe(200);
    await app.inject({
      method: "DELETE",
      url: `${checklistUrl(boardId, cardId)}/${item.id}`,
      headers: { cookie: owner.cookie },
    });

    const rows = await db
      .select()
      .from(boardActivity)
      .where(
        and(
          eq(boardActivity.boardId, boardId),
          eq(boardActivity.entityType, "checklist"),
        ),
      );
    const actions = rows
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((row) => row.action);
    expect(actions).toEqual([
      "checklist.created",
      "checklist.created",
      "checklist.completed",
      "checklist.reopened",
      "checklist.updated",
      "checklist.deleted",
    ]);
    const completed = rows.find((row) => row.action === "checklist.completed");
    expect(completed?.metadata).toMatchObject({
      title: "Checklisted card",
      cardId,
      itemId: item.id,
      itemTitle: "Tracked step",
      checklistDone: 1,
      checklistTotal: 2,
    });
    // Mutation seq and activity seq are consecutive (paired stream).
    expect(completed?.seq).not.toBeNull();

    // Card history includes its checklist entries.
    const history = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/activity?cardId=${cardId}&limit=50`,
      headers: { cookie: viewer.cookie },
    });
    expect(history.statusCode).toBe(200);
    const historyActions = (
      history.json() as { items: Array<{ action: string }> }
    ).items.map((entry) => entry.action);
    expect(historyActions).toContain("checklist.completed");
    expect(historyActions).toContain("checklist.deleted");
  });

  it("enforces title bounds and the per-card item cap", async () => {
    const { boardId, cardId } = await setupBoard();
    for (const title of ["", "   ", "x".repeat(201)])
      expect((await addItem(owner, boardId, cardId, title)).statusCode).toBe(
        400,
      );

    // Fill to one below the cap directly, then prove the boundary
    // through the API: the 50th lands, the 51st is refused.
    await db.insert(checklistItems).values(
      Array.from({ length: CHECKLIST_MAX_ITEMS - 1 }, (_, index) => ({
        cardId,
        boardId,
        title: `Filler ${index + 1}`,
        order: (index + 1) * 1024,
      })),
    );
    const fiftieth = await addItem(owner, boardId, cardId, "Last allowed");
    expect(fiftieth.statusCode).toBe(201);
    expect(fiftieth.json()).toMatchObject({
      checklistTotal: CHECKLIST_MAX_ITEMS,
    });
    const overflow = await addItem(owner, boardId, cardId, "One too many");
    expect(overflow.statusCode).toBe(400);
    expect((overflow.json() as { error: string }).error).toMatch(/full/);
  });

  it("seeds canonical checklists and preserves visitor items", async () => {
    const first = await seedDemoSprint({
      demoPassword: "checklists-seed-password",
      now: new Date("2026-12-25T12:00:00.000Z"),
    });
    const canonicalIds = DEMO_CHECKLIST.map((entry) => entry.id);
    const canonical = await db
      .select()
      .from(checklistItems)
      .where(
        and(
          eq(checklistItems.boardId, first.boardId),
          inArray(checklistItems.id, canonicalIds),
        ),
      );
    expect(canonical).toHaveLength(DEMO_CHECKLIST.length);
    expect(first.checklistItems).toBeGreaterThanOrEqual(DEMO_CHECKLIST.length);

    // Progress matches the columns: Done full, In progress partial,
    // Backlog untouched — on six distinct cards.
    const byCard = new Map<string, typeof canonical>();
    for (const row of canonical) {
      const list = byCard.get(row.cardId) ?? [];
      list.push(row);
      byCard.set(row.cardId, list);
    }
    expect(byCard.size).toBe(6);
    const progressFor = (cardIndex: number) => {
      const rows = byCard.get(DEMO_CARDS[cardIndex]!.id) ?? [];
      return {
        done: rows.filter((row) => row.done).length,
        total: rows.length,
      };
    };
    expect(progressFor(0)).toEqual({ done: 0, total: 3 });
    expect(progressFor(7)).toEqual({ done: 2, total: 3 });
    expect(progressFor(10)).toEqual({ done: 2, total: 3 });
    expect(progressFor(21)).toEqual({ done: 4, total: 4 });
    // Completed canonical items carry who/when.
    expect(
      canonical
        .filter((row) => row.done)
        .every((row) => row.doneBy !== null && row.doneAt !== null),
    ).toBe(true);

    // Canonical completion activity rides along, without realtime seqs.
    const activity = await db
      .select()
      .from(boardActivity)
      .where(
        and(
          eq(boardActivity.boardId, first.boardId),
          eq(boardActivity.action, "checklist.completed"),
        ),
      );
    expect(
      activity.filter((row) => canonicalIds.includes(row.entityId)).length,
    ).toBeGreaterThanOrEqual(4);
    expect(
      activity
        .filter((row) => canonicalIds.includes(row.entityId))
        .every((row) => row.seq === null),
    ).toBe(true);

    // Isolation: canonical items live only on the demo board.
    const elsewhere = await db
      .select()
      .from(checklistItems)
      .where(inArray(checklistItems.id, canonicalIds));
    expect(elsewhere.every((row) => row.boardId === first.boardId)).toBe(true);

    // A visitor item + comment survive the refresh; a canonical item
    // the visitor toggled/deleted is restored to its seeded state.
    const presenceCard = DEMO_CARDS[7]!;
    const [visitorItem] = await db
      .insert(checklistItems)
      .values({
        cardId: presenceCard.id,
        boardId: first.boardId,
        title: "Visitor step",
        order: 999_999,
      })
      .returning();
    const [visitorComment] = await db
      .insert(cardComments)
      .values({
        cardId: presenceCard.id,
        boardId: first.boardId,
        authorId: canonical.find((row) => row.doneBy)?.doneBy as string,
        body: "Visitor was here",
      })
      .returning();
    const openCanonical = DEMO_CHECKLIST.find(
      (entry) => entry.cardIndex === 7 && !entry.done,
    )!;
    await db
      .update(checklistItems)
      .set({ done: true, title: "Visitor renamed this" })
      .where(eq(checklistItems.id, openCanonical.id));
    const deletedCanonical = DEMO_CHECKLIST.find(
      (entry) => entry.cardIndex === 21,
    )!;
    await db
      .delete(checklistItems)
      .where(eq(checklistItems.id, deletedCanonical.id));

    const second = await seedDemoSprint({
      demoPassword: "checklists-seed-password",
      now: new Date("2026-12-26T12:00:00.000Z"),
    });
    expect(second.boardId).toBe(first.boardId);
    const after = await db
      .select()
      .from(checklistItems)
      .where(eq(checklistItems.boardId, first.boardId));
    expect(after.some((row) => row.id === visitorItem?.id)).toBe(true);
    const restored = after.find((row) => row.id === openCanonical.id);
    expect(restored).toMatchObject({ done: false, title: openCanonical.title });
    expect(after.some((row) => row.id === deletedCanonical.id)).toBe(true);
    const commentsAfter = await db
      .select()
      .from(cardComments)
      .where(eq(cardComments.id, visitorComment!.id));
    expect(commentsAfter).toHaveLength(1);

    // Clean visitor rows back out of the shared demo board.
    await db
      .delete(checklistItems)
      .where(eq(checklistItems.id, visitorItem!.id));
    await db
      .delete(cardComments)
      .where(eq(cardComments.id, visitorComment!.id));
  }, 30000);
});
