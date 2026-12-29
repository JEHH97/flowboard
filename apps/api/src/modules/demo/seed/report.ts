import { and, eq, sql } from "drizzle-orm";
import {
  boardAutomations,
  boardLabels,
  cardComments,
  cards,
  checklistItems,
  columns,
  memberships,
} from "../../../platform/db/schema.js";
import {} from "../data/identity.js";
import {} from "../data/board.js";
import { type DemoSeedResult, type SeedContext } from "./context.js";

/**
 * Count what is actually in the database after the refresh,
 * not the dataset constants.
 */
export async function seedReport(
  ctx: SeedContext,
  alreadyInitialized: boolean,
): Promise<DemoSeedResult> {
  const { tx, boardId } = ctx;
  // Report what is actually in the database, not the dataset constants:
  // rows skipped over stable-id conflicts must not inflate the log.
  // Sequential: a transaction is one connection, and parallel
  // queries on it are deprecated by pg.
  const countRows = async (rows: Promise<Array<{ id: string }>>) =>
    (await rows).length;
  const columnCount = await countRows(
    tx
      .select({ id: columns.id })
      .from(columns)
      .where(
        and(eq(columns.boardId, boardId), sql`${columns.archivedAt} is null`),
      ),
  );
  const cardCount = await countRows(
    tx
      .select({ id: cards.id })
      .from(cards)
      .innerJoin(columns, eq(columns.id, cards.columnId))
      .where(
        and(
          eq(columns.boardId, boardId),
          sql`${columns.archivedAt} is null`,
          sql`${cards.archivedAt} is null`,
        ),
      ),
  );
  const archivedColumnCount = await countRows(
    tx
      .select({ id: columns.id })
      .from(columns)
      .where(
        and(
          eq(columns.boardId, boardId),
          sql`${columns.archivedAt} is not null`,
        ),
      ),
  );
  const archivedCardCount = await countRows(
    tx
      .select({ id: cards.id })
      .from(cards)
      .innerJoin(columns, eq(columns.id, cards.columnId))
      .where(
        and(
          eq(columns.boardId, boardId),
          sql`(${cards.archivedAt} is not null or ${columns.archivedAt} is not null)`,
        ),
      ),
  );
  const commentCount = await countRows(
    tx
      .select({ id: cardComments.id })
      .from(cardComments)
      .where(eq(cardComments.boardId, boardId)),
  );
  const checklistCount = await countRows(
    tx
      .select({ id: checklistItems.id })
      .from(checklistItems)
      .where(eq(checklistItems.boardId, boardId)),
  );
  const labelCount = await countRows(
    tx
      .select({ id: boardLabels.id })
      .from(boardLabels)
      .where(eq(boardLabels.boardId, boardId)),
  );
  const automationCount = await countRows(
    tx
      .select({ id: boardAutomations.id })
      .from(boardAutomations)
      .where(eq(boardAutomations.boardId, boardId)),
  );
  const memberCount = await countRows(
    tx
      .select({ id: memberships.userId })
      .from(memberships)
      .where(eq(memberships.boardId, boardId)),
  );
  return {
    boardId,
    initialized: !alreadyInitialized,
    columns: columnCount,
    cards: cardCount,
    comments: commentCount,
    checklistItems: checklistCount,
    archivedCards: archivedCardCount,
    archivedColumns: archivedColumnCount,
    automations: automationCount,
    labels: labelCount,
    members: memberCount,
  };
}
