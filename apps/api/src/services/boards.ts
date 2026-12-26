import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { BoardRole } from "@flowboard/shared";
import { db } from "../db/index.js";
import {
  boardLabels,
  boards,
  cardComments,
  cardLabels,
  cards,
  checklistItems,
  columns,
  memberships,
  users,
  workspaces,
} from "../db/schema.js";
import { ApiError } from "../errors.js";
import type { CardWithLabels, ColumnRow } from "./cards.js";

export type BoardColumn = ColumnRow & { cards: CardWithLabels[] };
export interface LoadedBoard {
  id: string;
  workspaceId: string;
  name: string;
  createdAt: Date;
  /** Board event sequence at snapshot time; clients resync on gaps. */
  realtimeSeq: number;
  role: BoardRole;
  columns: BoardColumn[];
}

/**
 * Loads a board with its columns, cards and label names in a single query
 * (previously one query per column).
 */
export async function loadBoard(
  boardId: string,
  role: BoardRole,
): Promise<LoadedBoard | null> {
  // Comment and checklist totals come from aggregated subqueries
  // joined once per card, so the snapshot stays a single query and
  // label joins can never multiply the counts.
  const commentCounts = db
    .select({
      cardId: cardComments.cardId,
      count: sql<number>`count(*)::int`.as("comment_count"),
    })
    .from(cardComments)
    .groupBy(cardComments.cardId)
    .as("comment_counts");
  const checklistCounts = db
    .select({
      cardId: checklistItems.cardId,
      total: sql<number>`count(*)::int`.as("checklist_total"),
      done: sql<number>`count(*) filter (where ${checklistItems.done})::int`.as(
        "checklist_done",
      ),
    })
    .from(checklistItems)
    .groupBy(checklistItems.cardId)
    .as("checklist_counts");
  const rows = await db
    .select({
      board: boards,
      column: columns,
      card: cards,
      labelName: boardLabels.name,
      commentCount: sql<number>`coalesce(${commentCounts.count}, 0)`,
      checklistDone: sql<number>`coalesce(${checklistCounts.done}, 0)`,
      checklistTotal: sql<number>`coalesce(${checklistCounts.total}, 0)`,
    })
    .from(boards)
    // Phase 3d: archived columns/cards never reach the snapshot, so
    // stats, search and filters (all snapshot-derived) exclude them.
    .leftJoin(
      columns,
      and(eq(columns.boardId, boards.id), isNull(columns.archivedAt)),
    )
    .leftJoin(
      cards,
      and(eq(cards.columnId, columns.id), isNull(cards.archivedAt)),
    )
    .leftJoin(commentCounts, eq(commentCounts.cardId, cards.id))
    .leftJoin(checklistCounts, eq(checklistCounts.cardId, cards.id))
    .leftJoin(cardLabels, eq(cardLabels.cardId, cards.id))
    .leftJoin(boardLabels, eq(boardLabels.id, cardLabels.labelId))
    .where(eq(boards.id, boardId))
    .orderBy(
      asc(columns.order),
      asc(columns.id),
      asc(cards.order),
      asc(cards.id),
      asc(boardLabels.name),
    );

  const first = rows[0];
  if (!first) return null;

  const columnsById = new Map<string, BoardColumn>();
  const cardsById = new Map<string, CardWithLabels>();
  for (const row of rows) {
    if (!row.column) continue;
    let column = columnsById.get(row.column.id);
    if (!column) {
      column = { ...row.column, cards: [] };
      columnsById.set(column.id, column);
    }
    if (!row.card) continue;
    let card = cardsById.get(row.card.id);
    if (!card) {
      card = {
        ...row.card,
        labels: [],
        commentCount: row.commentCount,
        checklistDone: row.checklistDone,
        checklistTotal: row.checklistTotal,
      };
      cardsById.set(card.id, card);
      column.cards.push(card);
    }
    if (row.labelName && !card.labels.includes(row.labelName))
      card.labels.push(row.labelName);
  }

  return {
    ...first.board,
    role,
    columns: [...columnsById.values()],
  };
}

export async function createBoardForUser(userId: string, name: string) {
  return db.transaction(async (tx) => {
    // Serialize workspace creation per user.
    const [account] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)
      .for("update");
    if (!account)
      throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
    let [workspace] = await tx
      .select()
      .from(workspaces)
      .where(eq(workspaces.ownerId, userId))
      .limit(1);
    if (!workspace)
      [workspace] = await tx
        .insert(workspaces)
        .values({ name: "Workspace", ownerId: userId })
        .returning();
    if (!workspace)
      throw new ApiError(500, "INTERNAL_ERROR", "Workspace unavailable");
    const [board] = await tx
      .insert(boards)
      .values({ workspaceId: workspace.id, name })
      .returning();
    if (!board) throw new ApiError(500, "INTERNAL_ERROR", "Board unavailable");
    await tx
      .insert(memberships)
      .values({ userId, boardId: board.id, role: "owner" });
    return board;
  });
}
