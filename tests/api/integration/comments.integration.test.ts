import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq, inArray } from "drizzle-orm";
import { buildApp } from "@api/app";
import { db } from "@api/platform/db/index";
import {
  boardActivity,
  cardComments,
  commentMentions,
} from "@api/platform/db/schema";
import { DEMO_COMMENTS, seedDemoSprint } from "@api/modules/demo/seed";
import { COMMENT_RATE_LIMIT } from "@api/modules/comments/service";

const suite = process.env.DATABASE_URL ? describe : describe.skip;

interface CommentBody {
  id: string;
  cardId: string;
  boardId: string;
  authorId: string;
  authorName: string;
  body: string;
  mentions: Array<{ userId: string; displayName: string }>;
  createdAt: string;
  editedAt: string | null;
}

suite("card comments (phase 3b)", () => {
  let app: FastifyInstance;

  // Registered once: credential endpoints are rate-limited per IP.
  let owner: User;
  let editor: User;
  let viewer: User;
  let outsider: User;

  beforeAll(async () => {
    app = await buildApp();
    owner = await register("Comment Owner");
    editor = await register("Comment Editor");
    viewer = await register("Comment Viewer");
    outsider = await register("Comment Outsider");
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
        email: `comments-${crypto.randomUUID()}@flowboard.dev`,
        password: "comments-test-password",
        displayName,
      },
    });
    expect(response.statusCode).toBe(201);
    const body = response.json() as { id: string; email: string };
    return { ...body, cookie: cookieHeader(response.headers) };
  }

  type User = Awaited<ReturnType<typeof register>>;

  async function invite(
    owner: User,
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
      payload: { name: "Comments board" },
    });
    const boardId = (boardResponse.json() as { id: string }).id;
    await invite(owner, boardId, editor, "editor");
    await invite(owner, boardId, viewer, "viewer");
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
      payload: { title: "Discussed card", columnId, labels: ["Bug", "Urgent"] },
    });
    expect(card.statusCode).toBe(201);
    const cardId = (card.json() as { id: string }).id;
    return { owner, editor, viewer, boardId, columnId, cardId };
  }

  function commentsUrl(boardId: string, cardId: string) {
    return `/boards/${boardId}/cards/${cardId}/comments`;
  }

  async function postComment(
    user: User,
    boardId: string,
    cardId: string,
    payload: Record<string, unknown>,
  ) {
    return app.inject({
      method: "POST",
      url: commentsUrl(boardId, cardId),
      headers: { cookie: user.cookie },
      payload,
    });
  }

  async function listComments(user: User, boardId: string, cardId: string) {
    const response = await app.inject({
      method: "GET",
      url: commentsUrl(boardId, cardId),
      headers: { cookie: user.cookie },
    });
    expect(response.statusCode).toBe(200);
    return (response.json() as { items: CommentBody[] }).items;
  }

  async function snapshotCount(user: User, boardId: string, cardId: string) {
    const response = await app.inject({
      method: "GET",
      url: `/boards/${boardId}`,
      headers: { cookie: user.cookie },
    });
    expect(response.statusCode).toBe(200);
    const board = response.json() as {
      columns: Array<{
        cards: Array<{ id: string; commentCount: number; labels: string[] }>;
      }>;
    };
    const cards = board.columns.flatMap((column) => column.cards);
    // One row per card: label joins must not duplicate it.
    expect(cards.filter((card) => card.id === cardId)).toHaveLength(1);
    return cards.find((card) => card.id === cardId);
  }

  it("lets every role comment, viewers included, but not edit cards", async () => {
    const { owner, editor, viewer, boardId, cardId } = await setupBoard();

    const byOwner = await postComment(owner, boardId, cardId, {
      body: "Owner kicking off. @Comment Editor, thoughts?",
      mentionedUserIds: [editor.id],
    });
    expect(byOwner.statusCode).toBe(201);
    const ownerComment = byOwner.json() as CommentBody;
    expect(ownerComment.authorName).toBe("Comment Owner");
    expect(ownerComment.mentions).toEqual([
      { userId: editor.id, displayName: "Comment Editor" },
    ]);
    expect(ownerComment.editedAt).toBeNull();

    // Mention resolved from the body even without structured ids.
    const byEditor = await postComment(editor, boardId, cardId, {
      body: "@Comment Viewer you can weigh in too",
    });
    expect(byEditor.statusCode).toBe(201);
    expect((byEditor.json() as CommentBody).mentions).toEqual([
      { userId: viewer.id, displayName: "Comment Viewer" },
    ]);

    const byViewer = await postComment(viewer, boardId, cardId, {
      body: "Viewer here — commenting works, editing should not.",
    });
    expect(byViewer.statusCode).toBe(201);

    // The viewer still cannot edit the card itself.
    const cardEdit = await app.inject({
      method: "PATCH",
      url: `/boards/${boardId}/cards/${cardId}`,
      headers: { cookie: viewer.cookie },
      payload: { title: "Viewer takeover" },
    });
    expect(cardEdit.statusCode).toBe(403);

    // Non-members can neither read nor write the conversation.
    const deniedRead = await app.inject({
      method: "GET",
      url: commentsUrl(boardId, cardId),
      headers: { cookie: outsider.cookie },
    });
    expect(deniedRead.statusCode).toBe(403);
    const deniedWrite = await postComment(outsider, boardId, cardId, {
      body: "Let me in",
    });
    expect(deniedWrite.statusCode).toBe(403);

    const listed = await listComments(viewer, boardId, cardId);
    expect(listed.map((comment) => comment.authorName)).toEqual([
      "Comment Owner",
      "Comment Editor",
      "Comment Viewer",
    ]);

    // Snapshot count is exact despite the card carrying two labels.
    const snapshot = await snapshotCount(owner, boardId, cardId);
    expect(snapshot?.commentCount).toBe(3);
    expect(snapshot?.labels).toHaveLength(2);
  }, 30000);

  it("rejects invalid mentions, empty and overlong bodies", async () => {
    const { owner, boardId, cardId } = await setupBoard();
    // outsider is not a member of this board

    const badMention = await postComment(owner, boardId, cardId, {
      body: "@Comment Outsider hi",
      mentionedUserIds: [outsider.id],
    });
    expect(badMention.statusCode).toBe(400);

    const empty = await postComment(owner, boardId, cardId, { body: "   " });
    expect(empty.statusCode).toBe(400);

    const overlong = await postComment(owner, boardId, cardId, {
      body: "x".repeat(2001),
    });
    expect(overlong.statusCode).toBe(400);

    const malformed = await app.inject({
      method: "PATCH",
      url: `${commentsUrl(boardId, cardId)}/not-a-uuid`,
      headers: { cookie: owner.cookie },
      payload: { body: "hi" },
    });
    expect(malformed.statusCode).toBe(400);

    expect(await listComments(owner, boardId, cardId)).toEqual([]);
  }, 30000);

  it("enforces author-only edit and author-or-owner delete", async () => {
    const { owner, editor, viewer, boardId, cardId } = await setupBoard();
    const created = await postComment(editor, boardId, cardId, {
      body: "Editor's comment",
    });
    const comment = created.json() as CommentBody;
    const url = `${commentsUrl(boardId, cardId)}/${comment.id}`;

    // Nobody edits someone else's comment — not even the owner.
    for (const user of [owner, viewer]) {
      const attempt = await app.inject({
        method: "PATCH",
        url,
        headers: { cookie: user.cookie },
        payload: { body: "Rewritten by someone else" },
      });
      expect(attempt.statusCode).toBe(403);
    }

    const edited = await app.inject({
      method: "PATCH",
      url,
      headers: { cookie: editor.cookie },
      payload: { body: "Editor's comment, clarified. @Comment Owner" },
    });
    expect(edited.statusCode).toBe(200);
    const editedBody = edited.json() as CommentBody;
    expect(editedBody.body).toContain("clarified");
    expect(editedBody.editedAt).not.toBeNull();
    expect(editedBody.mentions).toEqual([
      { userId: owner.id, displayName: "Comment Owner" },
    ]);

    // A no-op edit records no activity.
    const activityBefore = await db
      .select()
      .from(boardActivity)
      .where(eq(boardActivity.boardId, boardId));
    const noop = await app.inject({
      method: "PATCH",
      url,
      headers: { cookie: editor.cookie },
      payload: { body: editedBody.body, mentionedUserIds: [owner.id] },
    });
    expect(noop.statusCode).toBe(200);
    const activityAfter = await db
      .select()
      .from(boardActivity)
      .where(eq(boardActivity.boardId, boardId));
    expect(activityAfter).toHaveLength(activityBefore.length);

    // Editor/viewer cannot delete another member's comment.
    const viewerComment = (
      await postComment(viewer, boardId, cardId, { body: "Viewer note" })
    ).json() as CommentBody;
    const editorDelete = await app.inject({
      method: "DELETE",
      url: `${commentsUrl(boardId, cardId)}/${viewerComment.id}`,
      headers: { cookie: editor.cookie },
    });
    expect(editorDelete.statusCode).toBe(403);

    // The owner moderates: deleting the viewer's comment works and
    // reports the new total.
    const ownerDelete = await app.inject({
      method: "DELETE",
      url: `${commentsUrl(boardId, cardId)}/${viewerComment.id}`,
      headers: { cookie: owner.cookie },
    });
    expect(ownerDelete.statusCode).toBe(200);
    expect(ownerDelete.json()).toMatchObject({ commentCount: 1 });
    expect((await snapshotCount(owner, boardId, cardId))?.commentCount).toBe(1);

    // The author deletes their own.
    const authorDelete = await app.inject({
      method: "DELETE",
      url,
      headers: { cookie: editor.cookie },
    });
    expect(authorDelete.statusCode).toBe(200);
    expect(await listComments(owner, boardId, cardId)).toEqual([]);
    expect((await snapshotCount(owner, boardId, cardId))?.commentCount).toBe(0);
  }, 30000);

  it("records comment activity in board and card history, sequenced", async () => {
    const { owner, boardId, cardId } = await setupBoard();
    const created = (
      await postComment(owner, boardId, cardId, { body: "First take" })
    ).json() as CommentBody;
    await app.inject({
      method: "PATCH",
      url: `${commentsUrl(boardId, cardId)}/${created.id}`,
      headers: { cookie: owner.cookie },
      payload: { body: "Second take" },
    });
    await app.inject({
      method: "DELETE",
      url: `${commentsUrl(boardId, cardId)}/${created.id}`,
      headers: { cookie: owner.cookie },
    });

    const boardPage = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/activity?limit=100`,
      headers: { cookie: owner.cookie },
    });
    const items = (
      boardPage.json() as {
        items: Array<{
          action: string;
          entityType: string;
          entityId: string;
          metadata: Record<string, unknown>;
          seq: number | null;
        }>;
      }
    ).items;
    const commentItems = items.filter((item) =>
      item.action.startsWith("comment."),
    );
    expect(commentItems.map((item) => item.action)).toEqual([
      "comment.deleted",
      "comment.updated",
      "comment.created",
    ]);
    for (const item of commentItems) {
      expect(item.entityType).toBe("comment");
      expect(item.entityId).toBe(created.id);
      expect(item.metadata).toMatchObject({
        title: "Discussed card",
        cardId,
        commentId: created.id,
      });
    }
    // Mutation + activity pairs: activity seqs step by two.
    const seqs = commentItems.map((item) => item.seq as number).reverse();
    expect(seqs[1]! - seqs[0]!).toBe(2);
    expect(seqs[2]! - seqs[1]!).toBe(2);

    // The per-card history includes the comment entries.
    const cardPage = await app.inject({
      method: "GET",
      url: `/boards/${boardId}/activity?cardId=${cardId}&limit=100`,
      headers: { cookie: owner.cookie },
    });
    const cardActions = (
      cardPage.json() as { items: Array<{ action: string }> }
    ).items.map((item) => item.action);
    expect(cardActions).toEqual([
      "comment.deleted",
      "comment.updated",
      "comment.created",
      "card.created",
    ]);
  }, 30000);

  it("rate-limits comment floods per author", async () => {
    const { owner, editor, boardId, cardId } = await setupBoard();
    await db.insert(cardComments).values(
      Array.from({ length: COMMENT_RATE_LIMIT }, (_, index) => ({
        cardId,
        boardId,
        authorId: owner.id,
        body: `flood ${index}`,
      })),
    );
    const blocked = await postComment(owner, boardId, cardId, {
      body: "one too many",
    });
    expect(blocked.statusCode).toBe(429);
    // Another author is unaffected.
    const allowed = await postComment(editor, boardId, cardId, {
      body: "still fine",
    });
    expect(allowed.statusCode).toBe(201);
  }, 30000);

  it("seeds the canonical conversation and preserves visitor comments", async () => {
    const first = await seedDemoSprint({
      demoPassword: "comments-seed-password",
      now: new Date("2026-12-25T12:00:00.000Z"),
    });
    const canonicalIds = DEMO_COMMENTS.map((entry) => entry.id);
    const canonical = await db
      .select()
      .from(cardComments)
      .where(
        and(
          eq(cardComments.boardId, first.boardId),
          inArray(cardComments.id, canonicalIds),
        ),
      );
    expect(canonical).toHaveLength(DEMO_COMMENTS.length);
    expect(
      new Set(canonical.map((row) => row.cardId)).size,
    ).toBeGreaterThanOrEqual(6);
    expect(canonical.some((row) => row.editedAt !== null)).toBe(true);

    const mentions = await db
      .select()
      .from(commentMentions)
      .where(inArray(commentMentions.commentId, canonicalIds));
    expect(mentions.length).toBe(
      DEMO_COMMENTS.reduce((sum, entry) => sum + entry.mentions.length, 0),
    );

    // Canonical comment activity rides along, without realtime seqs.
    const activity = await db
      .select()
      .from(boardActivity)
      .where(
        and(
          eq(boardActivity.boardId, first.boardId),
          eq(boardActivity.action, "comment.created"),
        ),
      );
    expect(
      activity.filter((row) => canonicalIds.includes(row.entityId)),
    ).toHaveLength(DEMO_COMMENTS.length);
    expect(
      activity
        .filter((row) => canonicalIds.includes(row.entityId))
        .every((row) => row.seq === null),
    ).toBe(true);

    // Isolation: canonical comments live only on the demo board.
    const elsewhere = await db
      .select()
      .from(cardComments)
      .where(inArray(cardComments.id, canonicalIds));
    expect(elsewhere.every((row) => row.boardId === first.boardId)).toBe(true);

    // A visitor comment survives the refresh; canonical times move.
    const [visitor] = await db
      .insert(cardComments)
      .values({
        cardId: canonical[0]!.cardId,
        boardId: first.boardId,
        authorId: canonical[0]!.authorId,
        body: "Visitor was here",
        createdAt: new Date("2026-12-25T11:00:00.000Z"),
      })
      .returning();
    const second = await seedDemoSprint({
      demoPassword: "comments-seed-password",
      now: new Date("2026-12-26T12:00:00.000Z"),
    });
    expect(second.boardId).toBe(first.boardId);
    const after = await db
      .select()
      .from(cardComments)
      .where(eq(cardComments.boardId, first.boardId));
    expect(after.some((row) => row.id === visitor?.id)).toBe(true);
    const refreshed = after.find((row) => row.id === DEMO_COMMENTS.at(-1)?.id);
    expect(refreshed?.createdAt.toISOString()).toBe(
      new Date(
        new Date("2026-12-26T12:00:00.000Z").getTime() -
          (DEMO_COMMENTS.at(-1)?.minutesAgo ?? 0) * 60_000,
      ).toISOString(),
    );
    // Clean the visitor row back out of the shared demo board.
    await db.delete(cardComments).where(eq(cardComments.id, visitor!.id));
  }, 30000);

  it("paginates long conversations newest-page-first with a cursor", async () => {
    const { boardId, cardId } = await setupBoard();
    // Inserted directly: the anti-spam comment rate limit (20/min per
    // author) is already exercised by the flood test above.
    await db.insert(cardComments).values(
      Array.from({ length: 7 }, (_, index) => ({
        boardId,
        cardId,
        authorId: owner.id,
        body: `page probe ${index}`,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)),
        updatedAt: new Date(Date.UTC(2026, 0, 1, 0, index)),
      })),
    );
    const first = await app.inject({
      method: "GET",
      url: `${commentsUrl(boardId, cardId)}?limit=3`,
      headers: { cookie: owner.cookie },
    });
    expect(first.statusCode).toBe(200);
    const firstPage = first.json() as {
      items: CommentBody[];
      nextCursor: string | null;
      total: number;
    };
    expect(firstPage.total).toBe(7);
    expect(firstPage.items.map((comment) => comment.body)).toEqual([
      "page probe 4",
      "page probe 5",
      "page probe 6",
    ]);
    expect(firstPage.nextCursor).toBeTruthy();

    const second = await app.inject({
      method: "GET",
      url: `${commentsUrl(boardId, cardId)}?limit=3&cursor=${encodeURIComponent(firstPage.nextCursor!)}`,
      headers: { cookie: owner.cookie },
    });
    const secondPage = second.json() as typeof firstPage;
    expect(secondPage.items.map((comment) => comment.body)).toEqual([
      "page probe 1",
      "page probe 2",
      "page probe 3",
    ]);

    const third = await app.inject({
      method: "GET",
      url: `${commentsUrl(boardId, cardId)}?limit=3&cursor=${encodeURIComponent(secondPage.nextCursor!)}`,
      headers: { cookie: owner.cookie },
    });
    const thirdPage = third.json() as typeof firstPage;
    expect(thirdPage.items.map((comment) => comment.body)).toEqual([
      "page probe 0",
    ]);
    expect(thirdPage.nextCursor).toBeNull();

    const badCursor = await app.inject({
      method: "GET",
      url: `${commentsUrl(boardId, cardId)}?cursor=not-a-cursor`,
      headers: { cookie: owner.cookie },
    });
    expect(badCursor.statusCode).toBe(400);
  }, 30000);
});
