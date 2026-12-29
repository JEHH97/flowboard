import { and, eq, sql } from "drizzle-orm";
import {
  boardActivity,
  cardComments,
  cards,
  checklistItems,
  columns,
  commentMentions,
} from "../../../platform/db/schema.js";
import { stableId } from "../data/identity.js";
import {} from "../data/board.js";
import { DEMO_CARDS } from "../data/cards.js";
import { DEMO_COMMENTS } from "../data/comments.js";
import { DEMO_CHECKLIST } from "../data/checklists.js";
import { demoDisplayName, resolveUser, type SeedContext } from "./context.js";

/**
 * Canonical comments (with mentions) and checklist items,
 * refreshed in place; only canonical rows are refreshed.
 */
export async function seedConversation(ctx: SeedContext): Promise<void> {
  const { tx, now, boardId } = ctx;
  // Canonical comments: upsert the sprint conversation with fresh
  // relative timestamps, exactly like canonical activity. Only rows
  // with canonical ids on this board (and card) are ever updated, so
  // sandbox comments live on cloned boards and a canonical id squatted on
  // another board is left completely alone — mentions included.
  const resolveDemoUser = (key: string) => resolveUser(ctx, key);
  for (const [index, entry] of DEMO_COMMENTS.entries()) {
    const card = DEMO_CARDS[entry.cardIndex];
    const authorId = resolveDemoUser(entry.author);
    if (!card || !authorId) continue;
    const [cardRow] = await tx
      .select({ id: cards.id })
      .from(cards)
      .innerJoin(columns, eq(columns.id, cards.columnId))
      .where(and(eq(cards.id, card.id), eq(columns.boardId, boardId)))
      .limit(1);
    if (!cardRow) continue;
    const createdAt = new Date(now.getTime() - entry.minutesAgo * 60_000);
    const editedAt = entry.editedMinutesAgo
      ? new Date(now.getTime() - entry.editedMinutesAgo * 60_000)
      : null;
    const values = {
      id: entry.id,
      cardId: card.id,
      boardId,
      authorId,
      body: entry.body,
      createdAt,
      updatedAt: editedAt ?? createdAt,
      editedAt,
    };
    const [inserted] = await tx
      .insert(cardComments)
      .values(values)
      .onConflictDoNothing()
      .returning({ id: cardComments.id });
    if (!inserted) {
      const [updated] = await tx
        .update(cardComments)
        .set({
          authorId: values.authorId,
          body: values.body,
          createdAt: values.createdAt,
          updatedAt: values.updatedAt,
          editedAt: values.editedAt,
        })
        .where(
          and(
            eq(cardComments.id, entry.id),
            eq(cardComments.boardId, boardId),
            eq(cardComments.cardId, card.id),
          ),
        )
        .returning({ id: cardComments.id });
      if (!updated) continue;
    }
    const mentionIds = entry.mentions.flatMap((key) => {
      const id = resolveDemoUser(key);
      return id ? [id] : [];
    });
    await tx
      .delete(commentMentions)
      .where(eq(commentMentions.commentId, entry.id));
    if (mentionIds.length)
      await tx
        .insert(commentMentions)
        .values(mentionIds.map((userId) => ({ commentId: entry.id, userId })))
        .onConflictDoNothing();
    // The matching activity entry, so the panel and the card
    // history tell the same story as the conversation.
    const activityValues = {
      id: stableId(801 + index),
      boardId,
      actorId: authorId,
      actorName: demoDisplayName(entry.author),
      entityType: "comment",
      entityId: entry.id,
      action: "comment.created",
      metadata: {
        title: card.title,
        cardId: card.id,
        commentId: entry.id,
        mentionedNames: entry.mentions.flatMap((key) => {
          const name = demoDisplayName(key);
          return name ? [name] : [];
        }),
      },
      seq: null,
      createdAt,
    };
    const [activityInserted] = await tx
      .insert(boardActivity)
      .values(activityValues)
      .onConflictDoNothing()
      .returning({ id: boardActivity.id });
    if (!activityInserted)
      await tx
        .update(boardActivity)
        .set({
          actorId: activityValues.actorId,
          actorName: activityValues.actorName,
          entityType: activityValues.entityType,
          entityId: activityValues.entityId,
          action: activityValues.action,
          metadata: activityValues.metadata,
          createdAt: activityValues.createdAt,
        })
        .where(
          and(
            eq(boardActivity.id, activityValues.id),
            eq(boardActivity.boardId, boardId),
          ),
        );
  }

  // Canonical checklist items: upsert the acceptance lists with
  // fresh relative completion times, exactly like canonical
  // comments. Only rows with canonical ids on this board (and
  // card) are ever updated, so sandbox items live on cloned boards and a
  // canonical id squatted on another board is left alone. The
  // version only bumps when canonical content actually changed, so
  // a routine reseed does not 409 an open dialog.
  const checklistPosition = new Map<string, number>();
  const seenChecklistByCard = new Map<number, number>();
  for (const entry of DEMO_CHECKLIST) {
    const position = (seenChecklistByCard.get(entry.cardIndex) ?? 0) + 1;
    seenChecklistByCard.set(entry.cardIndex, position);
    checklistPosition.set(entry.id, position);
  }
  for (const entry of DEMO_CHECKLIST) {
    const card = DEMO_CARDS[entry.cardIndex];
    if (!card) continue;
    const [cardRow] = await tx
      .select({ id: cards.id })
      .from(cards)
      .innerJoin(columns, eq(columns.id, cards.columnId))
      .where(and(eq(cards.id, card.id), eq(columns.boardId, boardId)))
      .limit(1);
    if (!cardRow) continue;
    const doneBy = entry.doneBy ? resolveDemoUser(entry.doneBy) : null;
    const doneAt =
      entry.done && entry.doneMinutesAgo !== null
        ? new Date(now.getTime() - entry.doneMinutesAgo * 60_000)
        : null;
    const order = (checklistPosition.get(entry.id) ?? 1) * 1024;
    const values = {
      id: entry.id,
      cardId: card.id,
      boardId,
      title: entry.title,
      done: entry.done,
      doneBy,
      doneAt,
      order,
      createdAt: new Date(now.getTime() - 60 * 24 * 3 * 60_000),
      updatedAt: doneAt ?? now,
    };
    const [inserted] = await tx
      .insert(checklistItems)
      .values(values)
      .onConflictDoNothing()
      .returning({ id: checklistItems.id });
    if (!inserted) {
      const [existing] = await tx
        .select()
        .from(checklistItems)
        .where(
          and(
            eq(checklistItems.id, entry.id),
            eq(checklistItems.boardId, boardId),
            eq(checklistItems.cardId, card.id),
          ),
        )
        .limit(1);
      if (!existing) continue;
      const changed =
        existing.title !== values.title ||
        existing.done !== values.done ||
        existing.doneBy !== values.doneBy ||
        existing.order !== values.order;
      await tx
        .update(checklistItems)
        .set({
          title: values.title,
          done: values.done,
          doneBy: values.doneBy,
          doneAt: values.doneAt,
          order: values.order,
          updatedAt: values.updatedAt,
          ...(changed ? { version: sql`${checklistItems.version} + 1` } : {}),
        })
        .where(eq(checklistItems.id, entry.id));
    }
  }

  // A few canonical checklist completions in the activity log, so
  // the panel and card histories match the ticked items above.
  const demoChecklistActivity = [
    { itemIndex: 7, actor: "ana", done: 2, total: 3 },
    { itemIndex: 10, actor: "sofia", done: 2, total: 3 },
    { itemIndex: 13, actor: "ana", done: 2, total: 3 },
    { itemIndex: 18, actor: "demo", done: 4, total: 4 },
  ];
  for (const [index, entry] of demoChecklistActivity.entries()) {
    const item = DEMO_CHECKLIST[entry.itemIndex];
    const card = item ? DEMO_CARDS[item.cardIndex] : undefined;
    const actorId = resolveDemoUser(entry.actor);
    if (!item || !card || !actorId || item.doneMinutesAgo === null) continue;
    const activityValues = {
      id: stableId(1001 + index),
      boardId,
      actorId,
      actorName: demoDisplayName(entry.actor),
      entityType: "checklist",
      entityId: item.id,
      action: "checklist.completed",
      metadata: {
        title: card.title,
        cardId: card.id,
        itemId: item.id,
        itemTitle: item.title,
        previousItemTitle: null,
        checklistDone: entry.done,
        checklistTotal: entry.total,
      },
      seq: null,
      createdAt: new Date(now.getTime() - item.doneMinutesAgo * 60_000),
    };
    const [activityInserted] = await tx
      .insert(boardActivity)
      .values(activityValues)
      .onConflictDoNothing()
      .returning({ id: boardActivity.id });
    if (!activityInserted)
      await tx
        .update(boardActivity)
        .set({
          actorId: activityValues.actorId,
          actorName: activityValues.actorName,
          entityType: activityValues.entityType,
          entityId: activityValues.entityId,
          action: activityValues.action,
          metadata: activityValues.metadata,
          createdAt: activityValues.createdAt,
        })
        .where(
          and(
            eq(boardActivity.id, activityValues.id),
            eq(boardActivity.boardId, boardId),
          ),
        );
  }
}
