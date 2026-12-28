import { and, asc, eq, gte, isNull, sql } from "drizzle-orm";
import {
  getBoardTemplate,
  type BoardRole,
  type BoardTemplate,
  type CreateBoard,
} from "@flowboard/shared";
import { db, type Executor } from "../../platform/db/index.js";
import {
  boardAutomations,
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
} from "../../platform/db/schema.js";
import { ApiError, badRequest } from "../../platform/errors.js";
import { recordActivity } from "../activity/service.js";
import type { CardWithLabels, ColumnRow } from "../cards/service.js";
import { allocateBoardSeq } from "../../platform/realtime/hub.js";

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

/**
 * Anti-abuse ceiling for board creation, template seeding included:
 * one account can create at most this many boards per rolling hour.
 * Generous for a person (and for the shared public demo account),
 * small enough that scripted creation cannot flood the database with
 * seeded columns, labels and sample cards. Same shape as the comment
 * rate limit: counted inside the creation transaction.
 */
export const BOARD_CREATE_RATE_LIMIT = 60;
export const BOARD_CREATE_RATE_WINDOW_MS = 60 * 60 * 1000;

/**
 * Seeds a template's columns, labels and (optionally) sample cards into
 * a board that was just created in the same transaction. Orders use the
 * board's 1024 fractional steps, so seeded content behaves exactly like
 * hand-made content for moves, archiving and rebalancing. Sample cards
 * are unassigned and dateless: they teach the flow, they do not invent
 * deadlines or owners. Automation rules the template carries
 * (Phase 3f) are created as ordinary editable rules, resolving
 * column/label names to this board's ids, in the same transaction.
 */
export async function applyBoardTemplate(
  executor: Executor,
  boardId: string,
  template: BoardTemplate,
  includeSampleCards: boolean,
  createdBy: string | null = null,
): Promise<void> {
  const insertedColumns = await executor
    .insert(columns)
    .values(
      template.columns.map((entry, index) => ({
        boardId,
        name: typeof entry === "string" ? entry : entry.name,
        wipLimit: typeof entry === "string" ? null : (entry.wipLimit ?? null),
        order: (index + 1) * 1024,
      })),
    )
    .returning({ id: columns.id, name: columns.name });
  const columnIdByName = new Map(
    insertedColumns.map((column) => [column.name, column.id]),
  );
  const insertedLabels = template.labels.length
    ? await executor
        .insert(boardLabels)
        .values(template.labels.map((label) => ({ boardId, ...label })))
        .returning({ id: boardLabels.id, name: boardLabels.name })
    : [];
  const labelIdByName = new Map(
    insertedLabels.map((label) => [label.name, label.id]),
  );
  if (template.automations.length) {
    const resolveColumn = (name: string) => {
      const id = columnIdByName.get(name);
      if (!id) throw new Error(`Template column missing: ${name}`);
      return id;
    };
    const resolveLabel = (name: string) => {
      const id = labelIdByName.get(name);
      if (!id) throw new Error(`Template label missing: ${name}`);
      return id;
    };
    await executor.insert(boardAutomations).values(
      template.automations.map((rule, index) => ({
        boardId,
        trigger:
          rule.trigger.type === "card.entered_column"
            ? {
                type: "card.entered_column" as const,
                columnId: resolveColumn(rule.trigger.column),
              }
            : { type: rule.trigger.type },
        conditions: {
          columnId: rule.conditions.column
            ? resolveColumn(rule.conditions.column)
            : null,
          labelId: rule.conditions.label
            ? resolveLabel(rule.conditions.label)
            : null,
        },
        action:
          rule.action.type === "move"
            ? {
                type: "move" as const,
                columnId: resolveColumn(rule.action.column),
                position: rule.action.position,
              }
            : rule.action.type === "add_label"
              ? {
                  type: "add_label" as const,
                  labelId: resolveLabel(rule.action.label),
                }
              : { type: "archive" as const },
        enabled: true,
        position: (index + 1) * 1024,
        createdBy,
      })),
    );
  }
  if (!includeSampleCards || template.sampleCards.length === 0) return;
  // Per-column counters keep sample order exact within each column.
  const nextOrderByColumn = new Map<string, number>();
  const cardValues = template.sampleCards.map((card) => {
    const columnId = columnIdByName.get(card.column);
    if (!columnId) throw new Error(`Template column missing: ${card.column}`);
    const order = (nextOrderByColumn.get(card.column) ?? 0) + 1024;
    nextOrderByColumn.set(card.column, order);
    const offset = (days: number | null | undefined) =>
      days === null || days === undefined
        ? null
        : new Date(Date.now() + days * 86_400_000);
    return {
      columnId,
      title: card.title,
      description: card.description ?? null,
      priority: card.priority ?? "none",
      startDate: offset(card.startOffsetDays),
      dueDate: offset(card.dueOffsetDays),
      order,
    };
  });
  // Inserted one by one (at most TEMPLATE_MAX_SAMPLE_CARDS) so label
  // wiring never depends on multi-row RETURNING order.
  const insertedCards: Array<{ id: string }> = [];
  for (const values of cardValues) {
    const [inserted] = await executor
      .insert(cards)
      .values(values)
      .returning({ id: cards.id });
    if (!inserted) throw new Error("Sample card was not created");
    insertedCards.push(inserted);
  }
  const cardLabelValues = template.sampleCards.flatMap((card, index) => {
    const cardId = insertedCards[index]?.id;
    if (!cardId) throw new Error("Sample card was not created");
    return card.labels.map((label) => {
      const labelId = labelIdByName.get(label);
      if (!labelId) throw new Error(`Template label missing: ${label}`);
      return { cardId, labelId };
    });
  });
  if (cardLabelValues.length)
    await executor.insert(cardLabels).values(cardLabelValues);
  const checklistValues = template.sampleCards.flatMap((card, index) => {
    const cardId = insertedCards[index]?.id;
    if (!cardId) throw new Error("Sample card was not created");
    return card.checklist.map((title, itemIndex) => ({
      cardId,
      boardId,
      title,
      order: (itemIndex + 1) * 1024,
    }));
  });
  if (checklistValues.length)
    await executor.insert(checklistItems).values(checklistValues);
}

/**
 * Records the board.created entry that starts a board's history, in the
 * creation transaction. It takes seq 1 so the snapshot sequence and the
 * activity log agree from the first load; no realtime event is
 * published because nobody can be subscribed to a board that did not
 * exist a moment ago. Template provenance (id, name, definition
 * version, whether samples were included) is snapshotted in metadata.
 */
export async function recordBoardCreated(
  executor: Executor,
  input: {
    boardId: string;
    actorId: string;
    name: string;
    template: BoardTemplate | null;
    includeSampleCards: boolean;
  },
): Promise<void> {
  const seq = await allocateBoardSeq(executor, input.boardId, 1);
  if (seq === null)
    throw new ApiError(500, "INTERNAL_ERROR", "Board unavailable");
  await recordActivity(executor, {
    boardId: input.boardId,
    actorId: input.actorId,
    entityType: "board",
    entityId: input.boardId,
    action: "board.created",
    metadata: {
      name: input.name,
      ...(input.template
        ? {
            templateId: input.template.id,
            templateName: input.template.name,
            templateVersion: input.template.version,
            includeSampleCards: input.includeSampleCards,
          }
        : {}),
    },
    seq,
  });
}

export async function createBoardForUser(
  userId: string,
  input: CreateBoard & { templateOverride?: BoardTemplate },
) {
  // Resolve the template before opening the transaction: an unknown id
  // is one consistent 400 and never leaves a half-seeded board behind.
  const template =
    input.templateOverride ??
    (input.templateId ? getBoardTemplate(input.templateId) : null);
  if (input.templateId && !template) throw badRequest("Unknown board template");
  const includeSampleCards = template
    ? (input.includeSampleCards ?? true)
    : false;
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
    const since = new Date(Date.now() - BOARD_CREATE_RATE_WINDOW_MS);
    const [recent] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(boards)
      .innerJoin(memberships, eq(memberships.boardId, boards.id))
      .where(
        and(
          eq(memberships.userId, userId),
          eq(memberships.role, "owner"),
          gte(boards.createdAt, since),
        ),
      );
    if ((recent?.count ?? 0) >= BOARD_CREATE_RATE_LIMIT)
      throw new ApiError(
        429,
        "RATE_LIMITED",
        "You are creating boards too fast. Wait a moment and try again.",
      );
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
      .values({ workspaceId: workspace.id, name: input.name })
      .returning();
    if (!board) throw new ApiError(500, "INTERNAL_ERROR", "Board unavailable");
    await tx
      .insert(memberships)
      .values({ userId, boardId: board.id, role: "owner" });
    // Board, membership, template seed and history commit together or
    // not at all: a failure mid-seed leaves no board behind.
    if (template)
      await applyBoardTemplate(
        tx,
        board.id,
        template,
        includeSampleCards,
        userId,
      );
    await recordBoardCreated(tx, {
      boardId: board.id,
      actorId: userId,
      name: input.name,
      template,
      includeSampleCards,
    });
    // The creation entry took seq 1; report the board as stored.
    return { ...board, realtimeSeq: 1 };
  });
}
