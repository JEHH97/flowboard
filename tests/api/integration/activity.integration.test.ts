import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { buildApp } from "@api/app";
import { db } from "@api/platform/db/index";
import { boardActivity } from "@api/platform/db/schema";
import { DEMO_ACTIVITY, seedDemoSprint } from "@api/modules/demo/seed";

const suite = process.env.DATABASE_URL ? describe : describe.skip;

interface ActivityItem {
  id: string;
  actorName: string | null;
  entityType: string;
  entityId: string;
  action: string;
  metadata: Record<string, unknown>;
  seq: number | null;
  createdAt: string;
}

suite("board activity (phase 3a)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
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
        email: `activity-${crypto.randomUUID()}@flowboard.dev`,
        password: "activity-test-password",
        displayName,
      },
    });
    expect(response.statusCode).toBe(201);
    return {
      id: (response.json() as { id: string }).id,
      email: (response.json() as { email: string }).email,
      cookie: cookieHeader(response.headers),
    };
  }

  async function activity(
    cookie: string,
    boardId: string,
    query = "",
  ): Promise<{ items: ActivityItem[]; nextCursor: string | null }> {
    const response = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/activity${query}`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    return response.json() as {
      items: ActivityItem[];
      nextCursor: string | null;
    };
  }

  it("records exactly one entry per mutation, in order, with snapshots", async () => {
    const owner = await register("Activity Owner");
    const boardResponse = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie: owner.cookie },
      payload: { name: "Activity board" },
    });
    const boardId = (boardResponse.json() as { id: string }).id;
    // Phase 3e: creation itself starts the history with board.created.
    const initial = await activity(owner.cookie, boardId);
    expect(initial.items).toHaveLength(1);
    expect(initial.items[0]).toMatchObject({
      action: "board.created",
      entityType: "board",
      seq: 1,
      metadata: { name: "Activity board" },
    });

    const column = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/columns`,
      headers: { cookie: owner.cookie },
      payload: { name: "To do" },
    });
    const columnId = (column.json() as { id: string }).id;
    const column2 = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/columns`,
      headers: { cookie: owner.cookie },
      payload: { name: "Doing" },
    });
    const column2Id = (column2.json() as { id: string }).id;

    const label = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/labels`,
      headers: { cookie: owner.cookie },
      payload: { name: "Urgent", color: "#ea580c" },
    });
    const labelId = (label.json() as { id: string }).id;
    // Recolouring the same label is not a second creation.
    await app.inject({
      method: "POST",
      url: `/boards/${boardId}/labels`,
      headers: { cookie: owner.cookie },
      payload: { name: "Urgent", color: "#d64545" },
    });

    const card = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie: owner.cookie },
      payload: { title: "First card", columnId, labels: ["Urgent"] },
    });
    expect(card.statusCode).toBe(201);
    const cardBody = card.json() as { id: string; version: number };

    await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/cards/${cardBody.id}`,
      headers: { cookie: owner.cookie },
      payload: { title: "First card, edited", assigneeId: owner.id },
    });
    const moved = await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/cards/${cardBody.id}/move`,
      headers: { cookie: owner.cookie },
      payload: { columnId: column2Id, version: cardBody.version + 1 },
    });
    expect(moved.statusCode).toBe(200);

    await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/columns/${columnId}`,
      headers: { cookie: owner.cookie },
      payload: { name: "Backlog" },
    });
    const boardSnapshot = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie: owner.cookie },
    });
    const columns = (
      boardSnapshot.json() as {
        columns: Array<{ id: string; version: number }>;
      }
    ).columns;
    const doing = columns.find((entry) => entry.id === column2Id);
    await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/columns/${column2Id}/move`,
      headers: { cookie: owner.cookie },
      payload: { version: doing?.version, beforeColumnId: columnId },
    });
    await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}`,
      headers: { cookie: owner.cookie },
      payload: { name: "Activity board, renamed" },
    });
    await app.inject({
      method: "DELETE",
      url: `/boards/${boardId}/labels/${labelId}`,
      headers: { cookie: owner.cookie },
    });
    // Permanent deletion only happens from the trash (Phase 3d):
    // archive first, then delete for good.
    await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards/${cardBody.id}/archive`,
      headers: { cookie: owner.cookie },
      payload: {},
    });
    await app.inject({
      method: "DELETE",
      url: `/boards/${boardId}/cards/${cardBody.id}`,
      headers: { cookie: owner.cookie },
    });
    await app.inject({
      method: "POST",
      url: `/boards/${boardId}/columns/${columnId}/archive`,
      headers: { cookie: owner.cookie },
      payload: {},
    });
    await app.inject({
      method: "DELETE",
      url: `/boards/${boardId}/columns/${columnId}`,
      headers: { cookie: owner.cookie },
    });

    const page = await activity(owner.cookie, boardId, "?limit=100");
    expect(page.items.map((item) => item.action)).toEqual([
      "column.deleted",
      "column.archived",
      "card.deleted",
      "card.archived",
      "label.deleted",
      "board.updated",
      "column.moved",
      "column.updated",
      "card.moved",
      "card.updated",
      "card.created",
      "label.created",
      "column.created",
      "column.created",
      "board.created",
    ]);
    // Snapshots survive deletion/rename of the entity they describe.
    const deletedCard = page.items.find(
      (item) => item.action === "card.deleted",
    );
    expect(deletedCard?.metadata).toMatchObject({
      title: "First card, edited",
      columnName: "Doing",
    });
    expect(deletedCard?.entityId).toBe(cardBody.id);
    const movedCard = page.items.find((item) => item.action === "card.moved");
    expect(movedCard?.metadata).toMatchObject({
      fromColumnName: "To do",
      toColumnName: "Doing",
    });
    const edited = page.items.find((item) => item.action === "card.updated");
    expect(edited?.metadata).toMatchObject({
      previousTitle: "First card",
      assigneeName: "Activity Owner",
    });
    expect(edited?.metadata.changedFields).toEqual(
      expect.arrayContaining(["title", "assignee"]),
    );
    expect(page.items[0]?.actorName).toBe("Activity Owner");
    // Activity seqs are the odd/even partners of mutation seqs: strictly
    // increasing by 2 in chronological order (recolour took one seq).
    const seqs = page.items.map((item) => item.seq as number).reverse();
    for (let i = 1; i < seqs.length; i += 1)
      expect((seqs[i] as number) > (seqs[i - 1] as number)).toBe(true);

    // Card filter keeps the deleted card's history readable.
    const cardPage = await activity(
      owner.cookie,
      boardId,
      `?cardId=${cardBody.id}`,
    );
    expect(cardPage.items.map((item) => item.action)).toEqual([
      "card.deleted",
      "card.archived",
      "card.moved",
      "card.updated",
      "card.created",
    ]);
  }, 30000);

  it("paginates by cursor without duplicates and bounds the limit", async () => {
    const owner = await register("Pager");
    const boardResponse = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie: owner.cookie },
      payload: { name: "Paged board" },
    });
    const boardId = (boardResponse.json() as { id: string }).id;
    for (let index = 0; index < 7; index += 1)
      await app.inject({
        method: "POST",
        url: `/boards/${boardId}/columns`,
        headers: { cookie: owner.cookie },
        payload: { name: `Column ${index}` },
      });

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await activity(
        owner.cookie,
        boardId,
        `?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor);
    // Seven column entries plus the board.created entry (3e).
    expect(seen).toHaveLength(8);
    expect(new Set(seen).size).toBe(8);

    const tooBig = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/activity?limit=101`,
      headers: { cookie: owner.cookie },
    });
    expect(tooBig.statusCode).toBe(400);
    const badCursor = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/activity?cursor=not-a-cursor`,
      headers: { cookie: owner.cookie },
    });
    expect(badCursor.statusCode).toBe(400);
  }, 30000);

  it("lets viewers read, denies non-members, records joins once", async () => {
    const owner = await register("Join Owner");
    const viewer = await register("Join Viewer");
    const outsider = await register("Outsider");
    const boardResponse = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie: owner.cookie },
      payload: { name: "Join board" },
    });
    const boardId = (boardResponse.json() as { id: string }).id;

    const denied = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/activity`,
      headers: { cookie: outsider.cookie },
    });
    expect(denied.statusCode).toBe(403);

    const invite = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/invites`,
      headers: { cookie: owner.cookie },
      payload: { email: viewer.email, role: "viewer" },
    });
    expect(invite.statusCode).toBe(201);
    const inviteUrl = (invite.json() as { inviteUrl: string }).inviteUrl;
    const token = inviteUrl.split("/invite/")[1];
    const accepted = await app.inject({
      method: "POST",
      url: `/invites/${token}/accept`,
      headers: { cookie: viewer.cookie },
      payload: {},
    });
    expect(accepted.statusCode).toBe(200);

    const page = await activity(viewer.cookie, boardId);
    // member.joined on top of the board.created entry (3e).
    expect(page.items).toHaveLength(2);
    expect(page.items[0]).toMatchObject({
      action: "member.joined",
      entityType: "member",
      entityId: viewer.id,
      metadata: { memberName: "Join Viewer", role: "viewer" },
    });
  }, 30000);

  it("rolls back activity with a failed mutation", async () => {
    const owner = await register("Rollback Owner");
    const boardResponse = await app.inject({
      method: "POST",
      url: "/boards",
      headers: { cookie: owner.cookie },
      payload: { name: "Rollback board" },
    });
    const boardId = (boardResponse.json() as { id: string }).id;
    const column = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/columns`,
      headers: { cookie: owner.cookie },
      payload: { name: "Only column" },
    });
    const columnId = (column.json() as { id: string }).id;
    const before = (await activity(owner.cookie, boardId)).items.length;

    // Unknown label fails inside the transaction, after the card insert
    // would have happened in a non-transactional design.
    const failed = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie: owner.cookie },
      payload: { title: "Doomed", columnId, labels: ["NoSuchLabel"] },
    });
    expect(failed.statusCode).toBe(400);
    // Stale-version move conflicts and must not record either.
    const card = await app.inject({
      method: "POST",
      url: `/boards/${boardId}/cards`,
      headers: { cookie: owner.cookie },
      payload: { title: "Survivor", columnId, labels: [] },
    });
    const cardId = (card.json() as { id: string }).id;
    const conflicted = await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/cards/${cardId}/move`,
      headers: { cookie: owner.cookie },
      payload: { columnId, version: 99 },
    });
    expect(conflicted.statusCode).toBe(409);

    const after = await activity(owner.cookie, boardId, "?limit=100");
    expect(after.items).toHaveLength(before + 1);
    expect(after.items.some((item) => item.metadata.title === "Doomed")).toBe(
      false,
    );
    expect(after.items.some((item) => item.action === "card.moved")).toBe(
      false,
    );
  }, 30000);

  it("seeds canonical demo activity and preserves visitor entries", async () => {
    const first = await seedDemoSprint({
      demoPassword: "activity-seed-password",
      now: new Date("2026-12-25T12:00:00.000Z"),
    });
    const canonical = await db
      .select()
      .from(boardActivity)
      .where(
        and(
          eq(boardActivity.boardId, first.boardId),
          eq(boardActivity.id, DEMO_ACTIVITY[0]?.id as string),
        ),
      );
    expect(canonical).toHaveLength(1);

    const all = await db
      .select()
      .from(boardActivity)
      .where(eq(boardActivity.boardId, first.boardId));
    const canonicalIds = new Set(DEMO_ACTIVITY.map((entry) => entry.id));
    expect(all.filter((row) => canonicalIds.has(row.id))).toHaveLength(
      DEMO_ACTIVITY.length,
    );
    // Seeded history has no realtime event.
    expect(
      all
        .filter((row) => canonicalIds.has(row.id))
        .every((row) => row.seq === null),
    ).toBe(true);

    // A visitor entry survives a refresh, and canonical timestamps move.
    const [visitor] = await db
      .insert(boardActivity)
      .values({
        boardId: first.boardId,
        actorName: "Visitor",
        entityType: "card",
        entityId: crypto.randomUUID(),
        action: "card.created",
        metadata: { title: "Visitor card" },
        createdAt: new Date("2026-12-25T11:00:00.000Z"),
      })
      .returning();
    const second = await seedDemoSprint({
      demoPassword: "activity-seed-password",
      now: new Date("2026-12-26T12:00:00.000Z"),
    });
    expect(second.boardId).toBe(first.boardId);
    const after = await db
      .select()
      .from(boardActivity)
      .where(eq(boardActivity.boardId, first.boardId));
    expect(after.some((row) => row.id === visitor?.id)).toBe(true);
    const refreshed = after.find((row) => row.id === DEMO_ACTIVITY.at(-1)?.id);
    expect(refreshed?.createdAt.toISOString()).toBe(
      new Date(
        new Date("2026-12-26T12:00:00.000Z").getTime() -
          (DEMO_ACTIVITY.at(-1)?.minutesAgo ?? 0) * 60_000,
      ).toISOString(),
    );
    // Isolation: canonical activity lives only on the demo board.
    const elsewhere = await db
      .select()
      .from(boardActivity)
      .where(eq(boardActivity.id, DEMO_ACTIVITY[0]?.id as string));
    expect(elsewhere).toHaveLength(1);
    expect(elsewhere[0]?.boardId).toBe(first.boardId);
  }, 30000);
});
