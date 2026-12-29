import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import {
  restorePlacement,
  type ActivityEntry,
  type ArchivedBoard,
  type ArchivedCardRecord,
  type ArchivedColumnRecord,
} from "@flowboard/shared";
import { db, type Executor } from "../../platform/db/index.js";
import { transact } from "../../platform/db/transaction.js";
import {
  boardLabels,
  cardAttachments,
  cardComments,
  cardLabels,
  cards,
  checklistItems,
  columns,
  users,
} from "../../platform/db/schema.js";
import {
  archivedColumnConflict,
  conflict,
  notFound,
} from "../../platform/errors.js";
import { recordActivity } from "../activity/service.js";
import {
  withLabels,
  type CardWithLabels,
  type ColumnRow,
} from "../cards/service.js";
import { allocateBoardSeq } from "../../platform/realtime/hub.js";

/**
 * Archive / trash (Phase 3d).
 *
 * Archiving is the primary, reversible removal: the row keeps its
 * fractional order, labels, comments and checklist, and leaves every
 * active read (snapshot, stats, search and filters are all derived
 * from the snapshot). An archived column takes its cards with it
 * untouched — cards archived individually before that stay archived
 * when the column comes back, so a column restores exactly as it
 * left. Archived content is read-only: edits, moves, comments and
 * checklist writes answer 409 until restored, while reads (comments,
 * checklist, activity, the trash list itself) keep working.
 * Permanent deletion exists only from the trash: deleting an active
 * card/column is a 409 that says to archive first, and the
 * card.deleted / column.deleted events + activity now mean exactly
 * that permanent deletion.
 */

export interface ArchiveCardResult {
  cardId: string;
  columnId: string;
  seq: number;
  activity: ActivityEntry;
}
export interface RestoreCardResult {
  card: CardWithLabels;
  ordering: Array<{
    cardId: string;
    columnId: string;
    order: number;
    version: number;
  }>;
  seq: number;
  activity: ActivityEntry;
}
export interface ArchiveColumnResult {
  columnId: string;
  cardIds: string[];
  seq: number;
  activity: ActivityEntry;
}
export interface RestoreColumnResult {
  column: ColumnRow;
  cards: CardWithLabels[];
  ordering: Array<{ columnId: string; order: number; version: number }>;
  seq: number;
  activity: ActivityEntry;
}
export interface PermanentDeleteResult {
  seq: number;
  activity: ActivityEntry;
  /** Attachment files to remove after commit (rows cascade away). */
  storageKeys: string[];
}

async function lockCardContext(tx: Executor, boardId: string, cardId: string) {
  const [existing] = await tx
    .select({ columnId: cards.columnId })
    .from(cards)
    .innerJoin(columns, eq(cards.columnId, columns.id))
    .where(and(eq(cards.id, cardId), eq(columns.boardId, boardId)))
    .limit(1);
  if (!existing) throw notFound("Card not found");
  // Lock the column first (the move/create order), then the card, so
  // archive/restore serialise against moves into the same column.
  const [column] = await tx
    .select()
    .from(columns)
    .where(eq(columns.id, existing.columnId))
    .limit(1)
    .for("update");
  if (!column) throw notFound("Column not found");
  const [card] = await tx
    .select()
    .from(cards)
    .where(eq(cards.id, cardId))
    .limit(1)
    .for("update");
  if (!card) throw notFound("Card not found");
  return { card, column };
}

export async function archiveCard(
  boardId: string,
  cardId: string,
  actorId: string,
): Promise<ArchiveCardResult> {
  return transact(async (tx) => {
    const { card, column } = await lockCardContext(tx, boardId, cardId);
    if (card.archivedAt) throw conflict("This card is already archived.");
    if (column.archivedAt) throw archivedColumnConflict();
    await tx
      .update(cards)
      .set({
        archivedAt: new Date(),
        archivedBy: actorId,
        version: sql`${cards.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(cards.id, cardId));
    const seq = await allocateBoardSeq(tx, boardId, 2);
    if (seq === null) throw notFound("Board not found");
    const activity = await recordActivity(tx, {
      boardId,
      actorId,
      entityType: "card",
      entityId: card.id,
      action: "card.archived",
      metadata: {
        title: card.title,
        columnId: column.id,
        columnName: column.name,
      },
      seq: seq + 1,
    });
    return { cardId: card.id, columnId: column.id, seq, activity };
  });
}

export async function restoreCard(
  boardId: string,
  cardId: string,
  actorId: string,
): Promise<RestoreCardResult> {
  return transact(async (tx) => {
    const { card, column } = await lockCardContext(tx, boardId, cardId);
    if (!card.archivedAt) throw conflict("This card is not archived.");
    if (column.archivedAt)
      throw conflict(
        "This card's column is archived. Restore the column first.",
      );
    const siblings = await tx
      .select({ id: cards.id, order: cards.order })
      .from(cards)
      .where(and(eq(cards.columnId, column.id), isNull(cards.archivedAt)))
      .orderBy(asc(cards.order), asc(cards.id))
      .for("update");
    const placement = restorePlacement(
      siblings.map((sibling) => sibling.order),
      card.order,
    );
    let order = placement.order;
    if (placement.rebalance) {
      const sequence = [
        ...siblings.slice(0, placement.index),
        { id: card.id, order: card.order },
        ...siblings.slice(placement.index),
      ];
      for (const [index, item] of sequence.entries()) {
        if (item.id === card.id) {
          order = (index + 1) * 1024;
          continue;
        }
        await tx
          .update(cards)
          .set({
            order: (index + 1) * 1024,
            version: sql`${cards.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(cards.id, item.id));
      }
    }
    const [updated] = await tx
      .update(cards)
      .set({
        archivedAt: null,
        archivedBy: null,
        order,
        version: sql`${cards.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(cards.id, cardId))
      .returning();
    if (!updated) throw notFound("Card not found");
    const restored = await withLabels(tx, updated);
    const ordering = await tx
      .select({
        cardId: cards.id,
        columnId: cards.columnId,
        order: cards.order,
        version: cards.version,
      })
      .from(cards)
      .where(and(eq(cards.columnId, column.id), isNull(cards.archivedAt)))
      .orderBy(asc(cards.order), asc(cards.id));
    const seq = await allocateBoardSeq(tx, boardId, 2);
    if (seq === null) throw notFound("Board not found");
    const activity = await recordActivity(tx, {
      boardId,
      actorId,
      entityType: "card",
      entityId: card.id,
      action: "card.restored",
      metadata: {
        title: card.title,
        columnId: column.id,
        columnName: column.name,
      },
      seq: seq + 1,
    });
    return { card: restored, ordering, seq, activity };
  });
}

export async function deleteCardPermanently(
  boardId: string,
  cardId: string,
  actorId: string,
): Promise<PermanentDeleteResult> {
  return transact(async (tx) => {
    const { card, column } = await lockCardContext(tx, boardId, cardId);
    if (!card.archivedAt && !column.archivedAt)
      throw conflict(
        "Archive the card before deleting it permanently. Permanent deletion is only available from Archived items.",
      );
    const [commentRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(cardComments)
      .where(eq(cardComments.cardId, cardId));
    const [checklistRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(checklistItems)
      .where(eq(checklistItems.cardId, cardId));
    const attachmentRows = await tx
      .select({ storageKey: cardAttachments.storageKey })
      .from(cardAttachments)
      .where(eq(cardAttachments.cardId, cardId));
    // FK cascades take labels, comments (+mentions), checklist
    // items and attachment rows with the card; board activity has
    // no FK and stays. Files are removed by the caller after
    // commit so quota and disk agree with the rows.
    await tx.delete(cards).where(eq(cards.id, cardId));
    const seq = await allocateBoardSeq(tx, boardId, 2);
    if (seq === null) throw notFound("Board not found");
    const activity = await recordActivity(tx, {
      boardId,
      actorId,
      entityType: "card",
      entityId: card.id,
      action: "card.deleted",
      metadata: {
        title: card.title,
        columnId: column.id,
        columnName: column.name,
        permanent: true,
        commentCount: commentRow?.count ?? 0,
        checklistTotal: checklistRow?.count ?? 0,
      },
      seq: seq + 1,
    });
    return {
      seq,
      activity,
      storageKeys: attachmentRows.map((row) => row.storageKey),
    };
  });
}

async function lockColumn(tx: Executor, boardId: string, columnId: string) {
  const [column] = await tx
    .select()
    .from(columns)
    .where(and(eq(columns.id, columnId), eq(columns.boardId, boardId)))
    .limit(1)
    .for("update");
  if (!column) throw notFound("Column not found");
  return column;
}

export async function archiveColumn(
  boardId: string,
  columnId: string,
  actorId: string,
): Promise<ArchiveColumnResult> {
  return transact(async (tx) => {
    const column = await lockColumn(tx, boardId, columnId);
    if (column.archivedAt) throw conflict("This column is already archived.");
    const activeCards = await tx
      .select({ id: cards.id })
      .from(cards)
      .where(and(eq(cards.columnId, columnId), isNull(cards.archivedAt)))
      .orderBy(asc(cards.order), asc(cards.id));
    await tx
      .update(columns)
      .set({
        archivedAt: new Date(),
        archivedBy: actorId,
        version: sql`${columns.version} + 1`,
      })
      .where(eq(columns.id, columnId));
    const seq = await allocateBoardSeq(tx, boardId, 2);
    if (seq === null) throw notFound("Board not found");
    const activity = await recordActivity(tx, {
      boardId,
      actorId,
      entityType: "column",
      entityId: column.id,
      action: "column.archived",
      metadata: { name: column.name, cardCount: activeCards.length },
      seq: seq + 1,
    });
    return {
      columnId: column.id,
      cardIds: activeCards.map((card) => card.id),
      seq,
      activity,
    };
  });
}

export async function restoreColumn(
  boardId: string,
  columnId: string,
  actorId: string,
): Promise<RestoreColumnResult> {
  return transact(async (tx) => {
    const column = await lockColumn(tx, boardId, columnId);
    if (!column.archivedAt) throw conflict("This column is not archived.");
    const siblings = await tx
      .select({ id: columns.id, order: columns.order })
      .from(columns)
      .where(and(eq(columns.boardId, boardId), isNull(columns.archivedAt)))
      .orderBy(asc(columns.order), asc(columns.id))
      .for("update");
    const placement = restorePlacement(
      siblings.map((sibling) => sibling.order),
      column.order,
    );
    let order = placement.order;
    if (placement.rebalance) {
      const sequence = [
        ...siblings.slice(0, placement.index),
        { id: column.id, order: column.order },
        ...siblings.slice(placement.index),
      ];
      for (const [index, item] of sequence.entries()) {
        if (item.id === column.id) {
          order = (index + 1) * 1024;
          continue;
        }
        await tx
          .update(columns)
          .set({
            order: (index + 1) * 1024,
            version: sql`${columns.version} + 1`,
          })
          .where(eq(columns.id, item.id));
      }
    }
    const [updated] = await tx
      .update(columns)
      .set({
        archivedAt: null,
        archivedBy: null,
        order,
        version: sql`${columns.version} + 1`,
      })
      .where(eq(columns.id, columnId))
      .returning();
    if (!updated) throw notFound("Column not found");
    // Only the cards that were active when the column left come back
    // with it; individually archived cards stay in the trash.
    const activeRows = await tx
      .select()
      .from(cards)
      .where(and(eq(cards.columnId, columnId), isNull(cards.archivedAt)))
      .orderBy(asc(cards.order), asc(cards.id));
    const restoredCards: CardWithLabels[] = [];
    for (const row of activeRows) restoredCards.push(await withLabels(tx, row));
    const ordering = await tx
      .select({
        columnId: columns.id,
        order: columns.order,
        version: columns.version,
      })
      .from(columns)
      .where(and(eq(columns.boardId, boardId), isNull(columns.archivedAt)))
      .orderBy(asc(columns.order), asc(columns.id));
    const seq = await allocateBoardSeq(tx, boardId, 2);
    if (seq === null) throw notFound("Board not found");
    const activity = await recordActivity(tx, {
      boardId,
      actorId,
      entityType: "column",
      entityId: column.id,
      action: "column.restored",
      metadata: { name: column.name, cardCount: restoredCards.length },
      seq: seq + 1,
    });
    return {
      column: updated,
      cards: restoredCards,
      ordering,
      seq,
      activity,
    };
  });
}

export async function deleteColumnPermanently(
  boardId: string,
  columnId: string,
  actorId: string,
): Promise<PermanentDeleteResult> {
  return transact(async (tx) => {
    const column = await lockColumn(tx, boardId, columnId);
    if (!column.archivedAt)
      throw conflict(
        "Archive the column before deleting it permanently. Permanent deletion is only available from Archived items.",
      );
    const columnCards = await tx
      .select({ id: cards.id })
      .from(cards)
      .where(eq(cards.columnId, columnId));
    const cardIds = columnCards.map((card) => card.id);
    let commentCount = 0;
    let checklistTotal = 0;
    if (cardIds.length) {
      const [commentRow] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(cardComments)
        .where(inArray(cardComments.cardId, cardIds));
      commentCount = commentRow?.count ?? 0;
      const [checklistRow] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(checklistItems)
        .where(inArray(checklistItems.cardId, cardIds));
      checklistTotal = checklistRow?.count ?? 0;
    }
    const attachmentRows = cardIds.length
      ? await tx
          .select({ storageKey: cardAttachments.storageKey })
          .from(cardAttachments)
          .where(inArray(cardAttachments.cardId, cardIds))
      : [];
    // Cascade: cards, and through them labels/comments/checklists
    // and attachment rows; files go after commit (caller).
    await tx.delete(columns).where(eq(columns.id, columnId));
    const seq = await allocateBoardSeq(tx, boardId, 2);
    if (seq === null) throw notFound("Board not found");
    const activity = await recordActivity(tx, {
      boardId,
      actorId,
      entityType: "column",
      entityId: column.id,
      action: "column.deleted",
      metadata: {
        name: column.name,
        permanent: true,
        cardCount: cardIds.length,
        commentCount,
        checklistTotal,
      },
      seq: seq + 1,
    });
    return {
      seq,
      activity,
      storageKeys: attachmentRows.map((row) => row.storageKey),
    };
  });
}

/**
 * The board's trash, newest first: individually archived cards in
 * active columns, plus archived columns carrying every card they
 * hold (active-when-archived and individually archived alike, so the
 * confirmation can count exactly what permanent deletion loses).
 * Every role may read it; only editors/owners act on it.
 */
export const ARCHIVED_MAX_ITEMS = 500;

export async function listArchived(
  boardId: string,
  limit = ARCHIVED_MAX_ITEMS,
): Promise<ArchivedBoard> {
  const bounded = Math.min(ARCHIVED_MAX_ITEMS, Math.max(1, limit));
  const archivedColumns = await db
    .select({ column: columns, archivedByName: users.displayName })
    .from(columns)
    .leftJoin(users, eq(users.id, columns.archivedBy))
    .where(and(eq(columns.boardId, boardId), isNotNull(columns.archivedAt)))
    .orderBy(desc(columns.archivedAt), desc(columns.id))
    .limit(bounded);
  const archivedColumnIds = archivedColumns.map((row) => row.column.id);

  const cardRows = await db
    .select({
      card: cards,
      columnName: columns.name,
      columnArchivedAt: columns.archivedAt,
      archivedByName: users.displayName,
    })
    .from(cards)
    .innerJoin(columns, eq(cards.columnId, columns.id))
    .leftJoin(users, eq(users.id, cards.archivedBy))
    .where(
      and(
        eq(columns.boardId, boardId),
        or(
          isNotNull(cards.archivedAt),
          archivedColumnIds.length
            ? inArray(cards.columnId, archivedColumnIds)
            : sql`false`,
        ),
      ),
    )
    .orderBy(asc(cards.order), asc(cards.id))
    .limit(bounded);

  const cardIds = cardRows.map((row) => row.card.id);
  const labelsByCard = new Map<string, string[]>();
  const commentCounts = new Map<string, number>();
  const checklistCounts = new Map<string, { done: number; total: number }>();
  if (cardIds.length) {
    const labelRows = await db
      .select({ cardId: cardLabels.cardId, name: boardLabels.name })
      .from(cardLabels)
      .innerJoin(boardLabels, eq(boardLabels.id, cardLabels.labelId))
      .where(inArray(cardLabels.cardId, cardIds))
      .orderBy(asc(boardLabels.name));
    for (const row of labelRows) {
      const list = labelsByCard.get(row.cardId) ?? [];
      list.push(row.name);
      labelsByCard.set(row.cardId, list);
    }
    const commentRows = await db
      .select({
        cardId: cardComments.cardId,
        count: sql<number>`count(*)::int`,
      })
      .from(cardComments)
      .where(inArray(cardComments.cardId, cardIds))
      .groupBy(cardComments.cardId);
    for (const row of commentRows) commentCounts.set(row.cardId, row.count);
    const checklistRows = await db
      .select({
        cardId: checklistItems.cardId,
        total: sql<number>`count(*)::int`,
        done: sql<number>`count(*) filter (where ${checklistItems.done})::int`,
      })
      .from(checklistItems)
      .where(inArray(checklistItems.cardId, cardIds))
      .groupBy(checklistItems.cardId);
    for (const row of checklistRows)
      checklistCounts.set(row.cardId, { done: row.done, total: row.total });
  }

  const toRecord = (row: (typeof cardRows)[number]) => ({
    id: row.card.id,
    columnId: row.card.columnId,
    title: row.card.title,
    description: row.card.description,
    order: row.card.order,
    version: row.card.version,
    assigneeId: row.card.assigneeId,
    dueDate: row.card.dueDate ? row.card.dueDate.toISOString() : null,
    labels: labelsByCard.get(row.card.id) ?? [],
    commentCount: commentCounts.get(row.card.id) ?? 0,
    checklistDone: checklistCounts.get(row.card.id)?.done ?? 0,
    checklistTotal: checklistCounts.get(row.card.id)?.total ?? 0,
    archivedAt: row.card.archivedAt ? row.card.archivedAt.toISOString() : null,
    archivedBy: row.card.archivedBy,
  });

  const standalone: ArchivedCardRecord[] = cardRows
    .filter((row) => row.card.archivedAt && !row.columnArchivedAt)
    .map((row) => ({
      ...toRecord(row),
      archivedAt: (row.card.archivedAt as Date).toISOString(),
      columnName: row.columnName,
      archivedByName: row.archivedByName,
    }))
    .sort(
      (a, b) =>
        b.archivedAt.localeCompare(a.archivedAt) || b.id.localeCompare(a.id),
    );

  const columnRecords: ArchivedColumnRecord[] = archivedColumns.map(
    ({ column, archivedByName }) => ({
      id: column.id,
      boardId: column.boardId,
      name: column.name,
      order: column.order,
      version: column.version,
      archivedAt: (column.archivedAt as Date).toISOString(),
      archivedBy: column.archivedBy,
      archivedByName,
      cards: cardRows
        .filter((row) => row.card.columnId === column.id)
        .map(toRecord),
    }),
  );

  return { cards: standalone, columns: columnRecords };
}
