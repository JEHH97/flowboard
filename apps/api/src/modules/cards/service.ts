import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  orderBetween,
  type ActivityEntry,
  type AutomationEffect,
  type MoveCard,
  type MoveColumn,
} from "@flowboard/shared";
import { db, type Executor } from "../../platform/db/index.js";
import {
  boardLabels,
  boards,
  cardComments,
  cardLabels,
  cards,
  checklistItems,
  columns,
} from "../../platform/db/schema.js";
import {
  archivedCardConflict,
  archivedColumnConflict,
  badRequest,
  conflict,
  notFound,
} from "../../platform/errors.js";
import {
  finalizePendingMutations,
  recordActivity,
  type FinalizedMutation,
  type PendingMutation,
} from "../activity/service.js";
import { runAutomations } from "../automations/service.js";
import { allocateBoardSeq } from "../../platform/realtime/hub.js";

export type CardRow = typeof cards.$inferSelect;
export type ColumnRow = typeof columns.$inferSelect;
export type CardWithLabels = CardRow & {
  labels: string[];
  commentCount: number;
  checklistDone: number;
  checklistTotal: number;
  attachmentCount?: number;
  blockedByCount?: number;
  openBlockerCount?: number;
  customValues?: Record<string, string | number>;
};

const MIN_GAP = 1e-6;

export async function resolveLabelIds(
  executor: Executor,
  boardId: string,
  names: string[],
): Promise<string[]> {
  const unique = [...new Set(names)];
  if (!unique.length) return [];
  const found = await executor
    .select({ id: boardLabels.id, name: boardLabels.name })
    .from(boardLabels)
    .where(
      and(eq(boardLabels.boardId, boardId), inArray(boardLabels.name, unique)),
    );
  if (found.length !== unique.length)
    throw badRequest("Card contains an unknown label");
  const byName = new Map(found.map((label) => [label.name, label.id]));
  return unique.map((name) => byName.get(name) as string);
}

export async function setCardLabels(
  executor: Executor,
  cardId: string,
  labelIds: string[],
): Promise<void> {
  await executor.delete(cardLabels).where(eq(cardLabels.cardId, cardId));
  if (labelIds.length)
    await executor
      .insert(cardLabels)
      .values(labelIds.map((labelId) => ({ cardId, labelId })));
}

export async function getCardLabelNames(
  executor: Executor,
  cardId: string,
): Promise<string[]> {
  const rows = await executor
    .select({ name: boardLabels.name })
    .from(cardLabels)
    .innerJoin(boardLabels, eq(boardLabels.id, cardLabels.labelId))
    .where(eq(cardLabels.cardId, cardId))
    .orderBy(asc(boardLabels.name));
  return rows.map((row) => row.name);
}

export async function withLabels(
  executor: Executor,
  card: CardRow,
): Promise<CardWithLabels> {
  const labels = await getCardLabelNames(executor, card.id);
  const [countRow] = await executor
    .select({ count: sql<number>`count(*)::int` })
    .from(cardComments)
    .where(eq(cardComments.cardId, card.id));
  const [checklistRow] = await executor
    .select({
      total: sql<number>`count(*)::int`,
      done: sql<number>`count(*) filter (where ${checklistItems.done})::int`,
    })
    .from(checklistItems)
    .where(eq(checklistItems.cardId, card.id));
  return {
    ...card,
    labels,
    commentCount: countRow?.count ?? 0,
    checklistDone: checklistRow?.done ?? 0,
    checklistTotal: checklistRow?.total ?? 0,
  };
}

export async function nextCardOrder(
  executor: Executor,
  columnId: string,
): Promise<number> {
  const [row] = await executor
    .select({ max: sql<number | null>`max(${cards.order})` })
    .from(cards)
    // Archived cards keep their order for restore; new cards append
    // after the active tail (a restore collision is absorbed then).
    .where(and(eq(cards.columnId, columnId), isNull(cards.archivedAt)));
  return (row?.max ?? 0) + 1024;
}

export async function nextColumnOrder(
  executor: Executor,
  boardId: string,
): Promise<number> {
  const [row] = await executor
    .select({ max: sql<number | null>`max(${columns.order})` })
    .from(columns)
    .where(and(eq(columns.boardId, boardId), isNull(columns.archivedAt)));
  return (row?.max ?? 0) + 1024;
}

interface OrderedItem {
  id: string;
  order: number;
}

/**
 * Computes the fractional order for an item placed before/after a neighbor
 * (or appended when neither is given). Returns null when the gap is
 * exhausted and the caller must rebalance first.
 */
export function placementOrder(
  items: OrderedItem[],
  beforeId: string | null | undefined,
  afterId: string | null | undefined,
  neighborLabel: string,
): number | null {
  let previous: OrderedItem | undefined;
  let next: OrderedItem | undefined;
  if (afterId) {
    const index = items.findIndex((item) => item.id === afterId);
    if (index === -1) throw badRequest(`Unknown ${neighborLabel} position`);
    previous = items[index];
    next = items[index + 1];
    if (beforeId && next?.id !== beforeId)
      throw badRequest("before/after positions are not adjacent");
  } else if (beforeId) {
    const index = items.findIndex((item) => item.id === beforeId);
    if (index === -1) throw badRequest(`Unknown ${neighborLabel} position`);
    previous = items[index - 1];
    next = items[index];
  } else {
    previous = items.at(-1);
  }
  if (previous && next && next.order - previous.order < MIN_GAP) return null;
  if (!previous && next && next.order < MIN_GAP) return null;
  try {
    return orderBetween(previous?.order, next?.order);
  } catch {
    return null;
  }
}

export interface MoveCardResult {
  card: CardWithLabels;
  ordering: Array<{
    cardId: string;
    columnId: string;
    order: number;
    version: number;
  }>;
  seq: number;
  activity: ActivityEntry;
  events: FinalizedMutation[];
  automations: AutomationEffect[];
}

export async function moveCard(
  boardId: string,
  cardId: string,
  input: MoveCard,
  actorId: string,
): Promise<MoveCardResult> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        columnId: cards.columnId,
        title: cards.title,
        archivedAt: cards.archivedAt,
      })
      .from(cards)
      .innerJoin(columns, eq(cards.columnId, columns.id))
      .where(and(eq(cards.id, cardId), eq(columns.boardId, boardId)))
      .limit(1);
    if (!existing) throw notFound("Card not found");
    if (existing.archivedAt) throw archivedCardConflict();

    // Lock source and destination columns in id order to serialize moves
    // and avoid deadlocks between opposite-direction moves.
    const columnIds = [...new Set([existing.columnId, input.columnId])].sort();
    const locked = await tx
      .select({
        id: columns.id,
        name: columns.name,
        archivedAt: columns.archivedAt,
      })
      .from(columns)
      .where(and(eq(columns.boardId, boardId), inArray(columns.id, columnIds)))
      .orderBy(asc(columns.id))
      .for("update");
    const destinationColumn = locked.find(
      (column) => column.id === input.columnId,
    );
    if (!destinationColumn) throw notFound("Column not found");
    if (destinationColumn.archivedAt) throw archivedColumnConflict();
    if (locked.some((column) => column.archivedAt))
      throw archivedColumnConflict();

    const [card] = await tx
      .select()
      .from(cards)
      .where(eq(cards.id, cardId))
      .limit(1)
      .for("update");
    if (!card) throw notFound("Card not found");
    if (card.archivedAt) throw archivedCardConflict();
    if (card.version !== input.version)
      throw conflict("Card was modified by someone else; reload the board");

    const destination = (
      await tx
        .select({ id: cards.id, order: cards.order })
        .from(cards)
        .where(
          and(eq(cards.columnId, input.columnId), isNull(cards.archivedAt)),
        )
        .orderBy(asc(cards.order), asc(cards.id))
    ).filter((item) => item.id !== cardId);

    let order = placementOrder(
      destination,
      input.beforeCardId,
      input.afterCardId,
      "card",
    );
    if (order === null) {
      const rebalanced = destination.map((item, index) => ({
        ...item,
        order: (index + 1) * 1024,
      }));
      for (const item of rebalanced)
        await tx
          .update(cards)
          .set({
            order: item.order,
            version: sql`${cards.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(cards.id, item.id));
      order = placementOrder(
        rebalanced,
        input.beforeCardId,
        input.afterCardId,
        "card",
      );
      if (order === null) throw conflict("Could not place the card");
    }

    const [updated] = await tx
      .update(cards)
      .set({
        columnId: input.columnId,
        order,
        version: input.version + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(cards.id, cardId), eq(cards.version, input.version)))
      .returning();
    if (!updated)
      throw conflict("Card was modified by someone else; reload the board");
    const movedCard = await withLabels(tx, updated);
    // Full destination ordering: a rebalance rewrites sibling
    // orders/versions, and clients must apply exactly that.
    const ordering = (
      await tx
        .select({
          cardId: cards.id,
          columnId: cards.columnId,
          order: cards.order,
          version: cards.version,
        })
        .from(cards)
        .where(
          and(eq(cards.columnId, input.columnId), isNull(cards.archivedAt)),
        )
        .orderBy(asc(cards.order), asc(cards.id))
    ).map((row) => ({ ...row }));
    const pending: PendingMutation[] = [
      {
        event: { type: "card.moved", card: movedCard, ordering },
        activity: {
          boardId,
          actorId,
          entityType: "card",
          entityId: movedCard.id,
          action: "card.moved",
          metadata: {
            title: movedCard.title,
            fromColumnId: existing.columnId,
            fromColumnName:
              locked.find((column) => column.id === existing.columnId)?.name ??
              null,
            toColumnId: input.columnId,
            toColumnName:
              locked.find((column) => column.id === input.columnId)?.name ??
              null,
          },
        },
      },
    ];
    // Phase 3f: arriving in a different column runs the board's
    // rules in this same transaction (reordering within a column
    // is not an entry and never fires).
    let automations: AutomationEffect[] = [];
    let finalCard = movedCard;
    if (existing.columnId !== input.columnId) {
      const run = await runAutomations(tx, {
        boardId,
        actorId,
        cardId,
        event: { type: "card.entered_column", columnId: input.columnId },
      });
      pending.push(...run.pending);
      automations = run.effects;
      if (run.card) finalCard = run.card;
    }
    const events = await finalizePendingMutations(tx, boardId, pending);
    const first = events[0] as FinalizedMutation;
    return {
      card: finalCard,
      ordering,
      seq: first.seq,
      activity: first.activity as ActivityEntry,
      events,
      automations,
    };
  });
}

export interface MoveColumnResult {
  column: ColumnRow;
  ordering: Array<{ columnId: string; order: number; version: number }>;
  seq: number;
  activity: ActivityEntry;
}

export async function moveColumn(
  boardId: string,
  columnId: string,
  input: MoveColumn,
  actorId: string,
): Promise<MoveColumnResult> {
  return db.transaction(async (tx) => {
    const [board] = await tx
      .select({ id: boards.id })
      .from(boards)
      .where(eq(boards.id, boardId))
      .limit(1)
      .for("update");
    if (!board) throw notFound("Board not found");

    const [column] = await tx
      .select()
      .from(columns)
      .where(and(eq(columns.id, columnId), eq(columns.boardId, boardId)))
      .limit(1)
      .for("update");
    if (!column) throw notFound("Column not found");
    if (column.archivedAt) throw archivedColumnConflict();
    if (column.version !== input.version)
      throw conflict("Column was modified by someone else; reload the board");

    const siblings = (
      await tx
        .select({ id: columns.id, order: columns.order })
        .from(columns)
        .where(and(eq(columns.boardId, boardId), isNull(columns.archivedAt)))
        .orderBy(asc(columns.order), asc(columns.id))
    ).filter((item) => item.id !== columnId);

    let order = placementOrder(
      siblings,
      input.beforeColumnId,
      input.afterColumnId,
      "column",
    );
    if (order === null) {
      const rebalanced = siblings.map((item, index) => ({
        ...item,
        order: (index + 1) * 1024,
      }));
      for (const item of rebalanced)
        await tx
          .update(columns)
          .set({ order: item.order, version: sql`${columns.version} + 1` })
          .where(eq(columns.id, item.id));
      order = placementOrder(
        rebalanced,
        input.beforeColumnId,
        input.afterColumnId,
        "column",
      );
      if (order === null) throw conflict("Could not place the column");
    }

    const [updated] = await tx
      .update(columns)
      .set({ order, version: input.version + 1 })
      .where(and(eq(columns.id, columnId), eq(columns.version, input.version)))
      .returning();
    if (!updated)
      throw conflict("Column was modified by someone else; reload the board");
    const ordering = (
      await tx
        .select({
          columnId: columns.id,
          order: columns.order,
          version: columns.version,
        })
        .from(columns)
        .where(and(eq(columns.boardId, boardId), isNull(columns.archivedAt)))
        .orderBy(asc(columns.order), asc(columns.id))
    ).map((row) => ({ ...row }));
    const seq = await allocateBoardSeq(tx, boardId, 2);
    if (seq === null) throw notFound("Board not found");
    const activity = await recordActivity(tx, {
      boardId,
      actorId,
      entityType: "column",
      entityId: updated.id,
      action: "column.moved",
      metadata: { name: updated.name },
      seq: seq + 1,
    });
    return { column: updated, ordering, seq, activity };
  });
}
