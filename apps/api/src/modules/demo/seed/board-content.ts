import { eq, sql } from "drizzle-orm";
import {
  boardLabels,
  cardLabels,
  cards,
  columns,
} from "../../../platform/db/schema.js";
import {} from "../data/identity.js";
import {
  DEMO_COLUMNS,
  DEMO_LABELS,
  type DemoColumnKey,
} from "../data/board.js";
import { DEMO_CARDS } from "../data/cards.js";
import { demoDueDate } from "../data/dates.js";
import { type SeedContext } from "./context.js";

/**
 * Canonical labels, columns and active cards: restore what a
 * visitor deleted, refresh due dates/positions, preserve edits.
 */
export async function seedBoardContent(ctx: SeedContext): Promise<{
  labelIds: Map<string, string>;
  columnIds: Map<DemoColumnKey, string>;
}> {
  const { tx, now, boardId, demoUserId, teamIds } = ctx;
  // Labels are identified by name within the board, so a label a visitor
  // recreated by hand is reused instead of duplicated.
  const labelIds = new Map<string, string>();
  const existingLabels = await tx
    .select({ id: boardLabels.id, name: boardLabels.name })
    .from(boardLabels)
    .where(eq(boardLabels.boardId, boardId));
  for (const label of existingLabels) labelIds.set(label.name, label.id);
  for (const label of DEMO_LABELS) {
    if (labelIds.has(label.name)) continue;
    const [inserted] = await tx
      .insert(boardLabels)
      .values({ id: label.id, boardId, name: label.name, color: label.color })
      .onConflictDoNothing()
      .returning({ id: boardLabels.id });
    if (inserted) {
      labelIds.set(label.name, inserted.id);
      continue;
    }
    // Stable id already used elsewhere: fall back to a fresh id rather
    // than touching the other board's label.
    const [fallback] = await tx
      .insert(boardLabels)
      .values({ boardId, name: label.name, color: label.color })
      .onConflictDoNothing()
      .returning({ id: boardLabels.id });
    if (fallback) labelIds.set(label.name, fallback.id);
  }

  // Columns: restore any canonical column a visitor deleted; existing
  // ones keep their (possibly renamed/reordered) state.
  const columnIds = new Map<DemoColumnKey, string>();
  const existingColumns = await tx
    .select({ id: columns.id, name: columns.name })
    .from(columns)
    .where(eq(columns.boardId, boardId));
  const existingColumnIds = new Set(existingColumns.map((c) => c.id));
  for (const [index, column] of DEMO_COLUMNS.entries()) {
    if (existingColumnIds.has(column.id)) {
      columnIds.set(column.key, column.id);
      continue;
    }
    const [inserted] = await tx
      .insert(columns)
      .values({
        id: column.id,
        boardId,
        name: column.name,
        order: (index + 1) * 1024,
        wipLimit:
          column.key === "in-progress"
            ? 5
            : column.key === "in-review"
              ? 4
              : column.key === "qa"
                ? 3
                : null,
      })
      .onConflictDoNothing()
      .returning({ id: columns.id });
    if (inserted) {
      columnIds.set(column.key, inserted.id);
      continue;
    }
    const byName = existingColumns.find((c) => c.name === column.name);
    if (byName) {
      columnIds.set(column.key, byName.id);
      continue;
    }
    const [fallback] = await tx
      .insert(columns)
      .values({ boardId, name: column.name, order: (index + 1) * 1024 })
      .returning({ id: columns.id });
    if (fallback) columnIds.set(column.key, fallback.id);
  }

  // Cards: existing canonical cards get fresh due dates and return
  // to their canonical column/order (Phase 3f: an automation may
  // have moved one; the demo restarts pristine), while visitor
  // edits to titles/descriptions and all visitor cards are kept.
  // Missing canonical cards are restored in full.
  const existingCards = await tx
    .select({ id: cards.id })
    .from(cards)
    .innerJoin(columns, eq(columns.id, cards.columnId))
    .where(eq(columns.boardId, boardId));
  const existingCardIds = new Set(existingCards.map((c) => c.id));
  // Canonical position within each column, so a restored card lands back
  // in its original slot instead of colliding with the first card.
  const canonicalPosition = new Map<string, number>();
  const seenByColumn = new Map<DemoColumnKey, number>();
  for (const demoCard of DEMO_CARDS) {
    const position = (seenByColumn.get(demoCard.column) ?? 0) + 1;
    seenByColumn.set(demoCard.column, position);
    canonicalPosition.set(demoCard.id, position);
  }

  for (const demoCard of DEMO_CARDS) {
    const dueDate = demoDueDate(now, demoCard.dueOffsetDays);
    const startDate = dueDate
      ? new Date(dueDate.getTime() - 2 * 86_400_000)
      : null;
    const priority = demoCard.labels.includes("Urgent")
      ? ("urgent" as const)
      : demoCard.labels.includes("Bug") || demoCard.labels.includes("Security")
        ? ("high" as const)
        : demoCard.column === "in-progress"
          ? ("medium" as const)
          : ("low" as const);
    if (existingCardIds.has(demoCard.id)) {
      const canonicalColumnId = columnIds.get(demoCard.column);
      await tx
        .update(cards)
        .set({
          dueDate,
          startDate,
          priority,
          ...(canonicalColumnId
            ? {
                columnId: canonicalColumnId,
                order: (canonicalPosition.get(demoCard.id) ?? 1) * 1024,
                archivedAt: null,
                archivedBy: null,
              }
            : {}),
          version: sql`${cards.version} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(cards.id, demoCard.id));
      continue;
    }
    const columnId = columnIds.get(demoCard.column);
    if (!columnId) continue;
    const position = canonicalPosition.get(demoCard.id) ?? 1;
    const assigneeId =
      demoCard.assignee === "demo"
        ? demoUserId
        : demoCard.assignee
          ? (teamIds.get(demoCard.assignee) ?? null)
          : null;
    const [inserted] = await tx
      .insert(cards)
      .values({
        id: demoCard.id,
        columnId,
        title: demoCard.title,
        description: demoCard.description ?? null,
        order: position * 1024,
        assigneeId,
        dueDate,
        startDate,
        priority,
      })
      .onConflictDoNothing()
      .returning({ id: cards.id });
    if (!inserted) continue; // Stable id lives on another board: skip it.
    const links = demoCard.labels.flatMap((name) => {
      const labelId = labelIds.get(name);
      return labelId ? [{ cardId: inserted.id, labelId }] : [];
    });
    if (links.length)
      await tx.insert(cardLabels).values(links).onConflictDoNothing();
  }

  return { labelIds, columnIds };
}
