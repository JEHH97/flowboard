import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm";
import {
  can,
  resolveMentionIds,
  type ActivityEntry,
  type BoardRole,
  type CommentPage,
  type CommentRecord,
  type CreateComment,
} from "@flowboard/shared";
import { db, type Executor } from "../../platform/db/index.js";
import {
  cardComments,
  cards,
  columns,
  commentMentions,
  memberships,
  users,
} from "../../platform/db/schema.js";
import {
  ApiError,
  archivedCardConflict,
  badRequest,
  forbidden,
  notFound,
} from "../../platform/errors.js";
import { getRole } from "../../platform/http/helpers.js";
import { recordActivity } from "../activity/service.js";
import { allocateBoardSeq } from "../../platform/realtime/hub.js";
import { notifyMany } from "../notifications/service.js";
import type { NotificationRecord } from "@flowboard/shared";

/**
 * Anti-spam ceiling for the public demo: at most this many new
 * comments per author per rolling minute. The demo account is shared
 * by every visitor, so this also bounds demo-wide comment floods.
 * Edits and deletes are not counted; the global IP rate limit in
 * app.ts still applies on top.
 */
export const COMMENT_RATE_LIMIT = 20;
export const COMMENT_RATE_WINDOW_MS = 60_000;

type CommentRow = typeof cardComments.$inferSelect;

async function mentionsFor(
  executor: Executor,
  commentIds: string[],
): Promise<Map<string, CommentRecord["mentions"]>> {
  const byComment = new Map<string, CommentRecord["mentions"]>();
  if (!commentIds.length) return byComment;
  const rows = await executor
    .select({
      commentId: commentMentions.commentId,
      userId: commentMentions.userId,
      displayName: users.displayName,
    })
    .from(commentMentions)
    .innerJoin(users, eq(users.id, commentMentions.userId))
    .where(inArray(commentMentions.commentId, commentIds))
    .orderBy(asc(users.displayName));
  for (const row of rows) {
    const list = byComment.get(row.commentId) ?? [];
    list.push({ userId: row.userId, displayName: row.displayName });
    byComment.set(row.commentId, list);
  }
  return byComment;
}

async function toRecord(
  executor: Executor,
  row: CommentRow,
): Promise<CommentRecord> {
  const [author] = await executor
    .select({ displayName: users.displayName })
    .from(users)
    .where(eq(users.id, row.authorId))
    .limit(1);
  const mentions = await mentionsFor(executor, [row.id]);
  return {
    id: row.id,
    cardId: row.cardId,
    boardId: row.boardId,
    authorId: row.authorId,
    authorName: author?.displayName ?? "Unknown",
    body: row.body,
    mentions: mentions.get(row.id) ?? [],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    editedAt: row.editedAt ? row.editedAt.toISOString() : null,
  };
}

export async function countCardComments(
  executor: Executor,
  cardId: string,
): Promise<number> {
  const [row] = await executor
    .select({ count: sql<number>`count(*)::int` })
    .from(cardComments)
    .where(eq(cardComments.cardId, cardId));
  return row?.count ?? 0;
}

interface CardContext {
  cardId: string;
  title: string;
  assigneeId: string | null;
}

/**
 * Locks the card row (serialising comment writes per card, so the
 * returned commentCount is exact) and verifies it lives on the board.
 */
async function lockCard(
  executor: Executor,
  boardId: string,
  cardId: string,
): Promise<CardContext> {
  const [card] = await executor
    .select({
      id: cards.id,
      title: cards.title,
      assigneeId: cards.assigneeId,
      archivedAt: cards.archivedAt,
      columnArchivedAt: columns.archivedAt,
    })
    .from(cards)
    .innerJoin(columns, eq(cards.columnId, columns.id))
    .where(and(eq(cards.id, cardId), eq(columns.boardId, boardId)))
    .limit(1)
    .for("update", { of: cards });
  if (!card) throw notFound("Card not found");
  // Archived cards are read-only: the conversation stays readable
  // (listComments) but nobody posts/edits/deletes until restored.
  if (card.archivedAt || card.columnArchivedAt) throw archivedCardConflict();
  return { cardId: card.id, title: card.title, assigneeId: card.assigneeId };
}

async function requireCommentRole(
  executor: Executor,
  actorId: string,
  boardId: string,
): Promise<BoardRole> {
  const role = await getRole(executor, actorId, boardId);
  if (!can(role, "comment")) throw forbidden("Board access denied");
  return role as BoardRole;
}

/**
 * Validates the structured mentions against board membership and
 * unions them with unambiguous "@Display Name" occurrences in the
 * body, so a client that forgets an id still stores the mention the
 * reader sees. Mentioning a non-member is rejected outright.
 */
async function resolveMentions(
  executor: Executor,
  boardId: string,
  body: string,
  mentionedUserIds: string[],
): Promise<string[]> {
  const members = await executor
    .select({ id: users.id, displayName: users.displayName })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.boardId, boardId));
  const memberIds = new Set(members.map((member) => member.id));
  const requested = [...new Set(mentionedUserIds)];
  if (requested.some((id) => !memberIds.has(id)))
    throw badRequest("Mentioned user is not a member of this board");
  return [...new Set([...requested, ...resolveMentionIds(body, members)])];
}

async function setMentions(
  executor: Executor,
  commentId: string,
  userIds: string[],
): Promise<void> {
  await executor
    .delete(commentMentions)
    .where(eq(commentMentions.commentId, commentId));
  if (userIds.length)
    await executor
      .insert(commentMentions)
      .values(userIds.map((userId) => ({ commentId, userId })));
}

export const COMMENT_PAGE_DEFAULT = 50;
export const COMMENT_PAGE_MAX = 100;

interface CommentCursor {
  createdAt: string;
  id: string;
}

function encodeCommentCursor(comment: CommentRecord): string {
  const cursor: CommentCursor = {
    createdAt: comment.createdAt,
    id: comment.id,
  };
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCommentCursor(raw: string): CommentCursor {
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    ) as Partial<CommentCursor>;
    if (
      typeof parsed.createdAt !== "string" ||
      Number.isNaN(Date.parse(parsed.createdAt)) ||
      typeof parsed.id !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(parsed.id)
    )
      throw new Error("bad cursor");
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch {
    throw badRequest("Invalid comments cursor");
  }
}

/**
 * Newest page of a card conversation, returned oldest-first for
 * reading. The cursor walks backwards (older pages) on
 * (created_at, id), so comments sharing an instant paginate without
 * duplicates or skips; `total` keeps the card-face count exact.
 */
export async function listComments(
  boardId: string,
  cardId: string,
  options: { limit?: number; cursor?: string } = {},
): Promise<CommentPage> {
  const limit = Math.min(
    Math.max(options.limit ?? COMMENT_PAGE_DEFAULT, 1),
    COMMENT_PAGE_MAX,
  );
  const [card] = await db
    .select({ id: cards.id })
    .from(cards)
    .innerJoin(columns, eq(cards.columnId, columns.id))
    .where(and(eq(cards.id, cardId), eq(columns.boardId, boardId)))
    .limit(1);
  if (!card) throw notFound("Card not found");
  const conditions = [
    eq(cardComments.cardId, cardId),
    eq(cardComments.boardId, boardId),
  ];
  if (options.cursor) {
    const cursor = decodeCommentCursor(options.cursor);
    conditions.push(
      sql`(${cardComments.createdAt}, ${cardComments.id}) < (${new Date(cursor.createdAt)}, ${cursor.id}::uuid)`,
    );
  }
  const rows = await db
    .select({ comment: cardComments, authorName: users.displayName })
    .from(cardComments)
    .innerJoin(users, eq(users.id, cardComments.authorId))
    .where(and(...conditions))
    .orderBy(desc(cardComments.createdAt), desc(cardComments.id))
    .limit(limit + 1);
  const pageRows = rows.slice(0, limit).reverse();
  const mentions = await mentionsFor(
    db,
    pageRows.map((row) => row.comment.id),
  );
  const items = pageRows.map((row) => ({
    id: row.comment.id,
    cardId: row.comment.cardId,
    boardId: row.comment.boardId,
    authorId: row.comment.authorId,
    authorName: row.authorName,
    body: row.comment.body,
    mentions: mentions.get(row.comment.id) ?? [],
    createdAt: row.comment.createdAt.toISOString(),
    updatedAt: row.comment.updatedAt.toISOString(),
    editedAt: row.comment.editedAt ? row.comment.editedAt.toISOString() : null,
  }));
  const oldest = items[0];
  return {
    items,
    nextCursor:
      rows.length > limit && oldest ? encodeCommentCursor(oldest) : null,
    total: await countCardComments(db, cardId),
  };
}

export interface CommentMutationResult {
  comment: CommentRecord;
  commentCount: number;
  seq: number;
  activity: ActivityEntry;
  notifications: NotificationRecord[];
}

export async function createComment(
  boardId: string,
  cardId: string,
  actorId: string,
  input: CreateComment,
): Promise<CommentMutationResult> {
  return db.transaction(async (tx) => {
    await requireCommentRole(tx, actorId, boardId);
    const card = await lockCard(tx, boardId, cardId);
    const mentionIds = await resolveMentions(
      tx,
      boardId,
      input.body,
      input.mentionedUserIds,
    );
    const since = new Date(Date.now() - COMMENT_RATE_WINDOW_MS);
    const [recent] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(cardComments)
      .where(
        and(
          eq(cardComments.authorId, actorId),
          gte(cardComments.createdAt, since),
        ),
      );
    if ((recent?.count ?? 0) >= COMMENT_RATE_LIMIT)
      throw new ApiError(
        429,
        "RATE_LIMITED",
        "You are commenting too fast. Wait a moment and try again.",
      );
    const [row] = await tx
      .insert(cardComments)
      .values({ cardId, boardId, authorId: actorId, body: input.body })
      .returning();
    if (!row) throw new Error("Could not create comment");
    await setMentions(tx, row.id, mentionIds);
    const comment = await toRecord(tx, row);
    const commentCount = await countCardComments(tx, cardId);
    const seq = await allocateBoardSeq(tx, boardId, 2);
    if (seq === null) throw notFound("Board not found");
    const activity = await recordActivity(tx, {
      boardId,
      actorId,
      entityType: "comment",
      entityId: row.id,
      action: "comment.created",
      metadata: {
        title: card.title,
        cardId,
        commentId: row.id,
        mentionedNames: comment.mentions.map((mention) => mention.displayName),
      },
      seq: seq + 1,
    });
    const participants = await tx
      .select({ authorId: cardComments.authorId })
      .from(cardComments)
      .where(eq(cardComments.cardId, cardId));
    const mentionNotifications = await notifyMany(tx, mentionIds, {
      boardId,
      cardId,
      actorId,
      type: "mention",
      title: "You were mentioned",
      body: card.title,
      groupKey: `mention:${cardId}`,
    });
    const commentRecipients = new Set<string>([
      ...(card.assigneeId ? [card.assigneeId] : []),
      ...participants.map((row) => row.authorId),
    ]);
    for (const id of mentionIds) commentRecipients.delete(id);
    const commentNotifications = await notifyMany(tx, commentRecipients, {
      boardId,
      cardId,
      actorId,
      type: "comment",
      title: "New comment",
      body: card.title,
      groupKey: `comment:${cardId}`,
    });
    return {
      comment,
      commentCount,
      seq,
      activity,
      notifications: [...mentionNotifications, ...commentNotifications],
    };
  });
}

export interface CommentUpdateResult {
  comment: CommentRecord;
  commentCount: number;
  /** Null when the edit changed nothing: no event, no activity. */
  seq: number | null;
  activity: ActivityEntry | null;
  notifications: NotificationRecord[];
}

export async function updateComment(
  boardId: string,
  cardId: string,
  commentId: string,
  actorId: string,
  input: CreateComment,
): Promise<CommentUpdateResult> {
  return db.transaction(async (tx) => {
    await requireCommentRole(tx, actorId, boardId);
    const card = await lockCard(tx, boardId, cardId);
    const [existing] = await tx
      .select()
      .from(cardComments)
      .where(
        and(
          eq(cardComments.id, commentId),
          eq(cardComments.cardId, cardId),
          eq(cardComments.boardId, boardId),
        ),
      )
      .limit(1)
      .for("update");
    if (!existing) throw notFound("Comment not found");
    // Only the author edits — not even the board owner.
    if (existing.authorId !== actorId)
      throw forbidden("Only the author can edit this comment");
    const mentionIds = await resolveMentions(
      tx,
      boardId,
      input.body,
      input.mentionedUserIds,
    );
    const currentMentions = await mentionsFor(tx, [commentId]);
    const currentIds = (currentMentions.get(commentId) ?? []).map(
      (mention) => mention.userId,
    );
    const unchanged =
      existing.body === input.body &&
      currentIds.length === mentionIds.length &&
      mentionIds.every((id) => currentIds.includes(id));
    const commentCount = await countCardComments(tx, cardId);
    if (unchanged)
      return {
        comment: await toRecord(tx, existing),
        commentCount,
        seq: null,
        activity: null,
        notifications: [],
      };
    const now = new Date();
    const [row] = await tx
      .update(cardComments)
      .set({ body: input.body, updatedAt: now, editedAt: now })
      .where(eq(cardComments.id, commentId))
      .returning();
    if (!row) throw notFound("Comment not found");
    await setMentions(tx, commentId, mentionIds);
    const comment = await toRecord(tx, row);
    const seq = await allocateBoardSeq(tx, boardId, 2);
    if (seq === null) throw notFound("Board not found");
    const activity = await recordActivity(tx, {
      boardId,
      actorId,
      entityType: "comment",
      entityId: commentId,
      action: "comment.updated",
      metadata: {
        title: card.title,
        cardId,
        commentId,
        mentionedNames: comment.mentions.map((mention) => mention.displayName),
      },
      seq: seq + 1,
    });
    const newMentions = mentionIds.filter((id) => !currentIds.includes(id));
    const notifications = await notifyMany(tx, newMentions, {
      boardId,
      cardId,
      actorId,
      type: "mention",
      title: "You were mentioned",
      body: card.title,
      groupKey: `mention:${cardId}`,
    });
    return { comment, commentCount, seq, activity, notifications };
  });
}

export interface CommentDeleteResult {
  commentId: string;
  cardId: string;
  commentCount: number;
  seq: number;
  activity: ActivityEntry;
}

export async function deleteComment(
  boardId: string,
  cardId: string,
  commentId: string,
  actorId: string,
): Promise<CommentDeleteResult> {
  return db.transaction(async (tx) => {
    const role = await requireCommentRole(tx, actorId, boardId);
    const card = await lockCard(tx, boardId, cardId);
    const [existing] = await tx
      .select()
      .from(cardComments)
      .where(
        and(
          eq(cardComments.id, commentId),
          eq(cardComments.cardId, cardId),
          eq(cardComments.boardId, boardId),
        ),
      )
      .limit(1)
      .for("update");
    if (!existing) throw notFound("Comment not found");
    // The author deletes their own; the owner moderates anyone's.
    if (existing.authorId !== actorId && role !== "owner")
      throw forbidden(
        "Only the author or the board owner can delete this comment",
      );
    await tx.delete(cardComments).where(eq(cardComments.id, commentId));
    const commentCount = await countCardComments(tx, cardId);
    const seq = await allocateBoardSeq(tx, boardId, 2);
    if (seq === null) throw notFound("Board not found");
    const activity = await recordActivity(tx, {
      boardId,
      actorId,
      entityType: "comment",
      entityId: commentId,
      action: "comment.deleted",
      metadata: { title: card.title, cardId, commentId },
      seq: seq + 1,
    });
    return { commentId, cardId, commentCount, seq, activity };
  });
}
