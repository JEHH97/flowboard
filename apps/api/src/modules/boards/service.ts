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
  cardCustomValues,
  cardDependencies,
  checklists,
  customFields,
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
import {
  DEMO_SANDBOX_MAX_BOARDS,
  DEMO_SANDBOX_MAX_CARDS,
} from "../../platform/demo-account.js";
import { recordActivity } from "../activity/service.js";
import type { CardWithLabels, ColumnRow } from "../cards/service.js";
import { allocateBoardSeq } from "../../platform/realtime/hub.js";

export type BoardColumn = ColumnRow & {
  cards: CardWithLabels[];
  totalCards?: number;
  hasMoreCards?: boolean;
};
export interface LoadedBoard {
  id: string;
  workspaceId: string;
  name: string;
  createdAt: Date;
  /** Board event sequence at snapshot time; clients resync on gaps. */
  realtimeSeq: number;
  role: BoardRole;
  customFields: Array<{
    id: string;
    boardId: string;
    name: string;
    type: "text" | "number" | "select" | "date";
    options: string[];
    position: number;
  }>;
  columns: BoardColumn[];
}

export const SNAPSHOT_CARDS_PER_COLUMN = 200;

/**
 * Loads a board snapshot: columns plus the first page of cards per
 * column (window function), with total/hasMore so clients can page
 * long columns through GET /boards/:id/cards. Comment/checklist counts
 * are scoped to this board only.
 */
export async function loadBoard(
  boardId: string,
  role: BoardRole,
  cardLimit = SNAPSHOT_CARDS_PER_COLUMN,
): Promise<LoadedBoard | null> {
  const [board] = await db
    .select()
    .from(boards)
    .where(eq(boards.id, boardId))
    .limit(1);
  if (!board) return null;
  const cols = await db
    .select()
    .from(columns)
    .where(and(eq(columns.boardId, boardId), isNull(columns.archivedAt)))
    .orderBy(asc(columns.order), asc(columns.id));
  const totals = await db.execute(sql`
    select column_id as "columnId", count(*)::int as total
    from cards where archived_at is null
      and column_id in (select id from columns where board_id=${boardId}::uuid and archived_at is null)
    group by column_id
  `);
  const totalByColumn = new Map(
    (
      totals as unknown as { rows: Array<{ columnId: string; total: number }> }
    ).rows.map((r) => [r.columnId, r.total]),
  );
  const ranked = db
    .select({
      id: cards.id,
      rn: sql<number>`row_number() over (partition by ${cards.columnId} order by ${cards.order}, ${cards.id})`.as(
        "rn",
      ),
    })
    .from(cards)
    .innerJoin(columns, eq(cards.columnId, columns.id))
    .where(
      and(
        eq(columns.boardId, boardId),
        isNull(columns.archivedAt),
        isNull(cards.archivedAt),
      ),
    )
    .as("ranked_cards");
  const commentCounts = db
    .select({
      cardId: cardComments.cardId,
      count: sql<number>`count(*)::int`.as("comment_count"),
    })
    .from(cardComments)
    .where(eq(cardComments.boardId, boardId))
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
    .where(eq(checklistItems.boardId, boardId))
    .groupBy(checklistItems.cardId)
    .as("checklist_counts");
  const rows = await db
    .select({
      card: cards,
      labelName: boardLabels.name,
      commentCount: sql<number>`coalesce(${commentCounts.count}, 0)`,
      checklistDone: sql<number>`coalesce(${checklistCounts.done}, 0)`,
      checklistTotal: sql<number>`coalesce(${checklistCounts.total}, 0)`,
    })
    .from(cards)
    .innerJoin(ranked, eq(ranked.id, cards.id))
    .leftJoin(commentCounts, eq(commentCounts.cardId, cards.id))
    .leftJoin(checklistCounts, eq(checklistCounts.cardId, cards.id))
    .leftJoin(cardLabels, eq(cardLabels.cardId, cards.id))
    .leftJoin(boardLabels, eq(boardLabels.id, cardLabels.labelId))
    .where(sql`${ranked.rn} <= ${cardLimit}`)
    .orderBy(
      asc(cards.columnId),
      asc(cards.order),
      asc(cards.id),
      asc(boardLabels.name),
    );
  const columnsById = new Map<string, BoardColumn>(
    cols.map((column) => [
      column.id,
      {
        ...column,
        cards: [],
        totalCards: totalByColumn.get(column.id) ?? 0,
        hasMoreCards: (totalByColumn.get(column.id) ?? 0) > cardLimit,
      } as BoardColumn,
    ]),
  );
  const cardsById = new Map<string, CardWithLabels>();
  for (const row of rows) {
    const column = columnsById.get(row.card.columnId);
    if (!column) continue;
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
  for (const column of columnsById.values())
    column.cards.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const fields = await db
    .select()
    .from(customFields)
    .where(eq(customFields.boardId, boardId))
    .orderBy(asc(customFields.position), asc(customFields.id));
  const cardIds = [...cardsById.keys()];
  if (cardIds.length) {
    const [values, deps, atts] = await Promise.all([
      db
        .select()
        .from(cardCustomValues)
        .where(eq(cardCustomValues.boardId, boardId)),
      db.execute(
        sql`select d.card_id as "cardId", count(*)::int as total, count(*) filter (where blocker.archived_at is null and bcol.name !~* '^(done|complete|completed|closed)$')::int as open from card_dependencies d join cards blocker on blocker.id=d.depends_on_card_id join columns bcol on bcol.id=blocker.column_id where d.board_id=${boardId}::uuid group by d.card_id`,
      ),
      db.execute(
        sql`select card_id as "cardId", count(*)::int as total from card_attachments where board_id=${boardId}::uuid and (expires_at is null or expires_at > now()) group by card_id`,
      ),
    ]);
    for (const v of values) {
      const c = cardsById.get(v.cardId);
      if (c) {
        c.customValues ??= {};
        c.customValues[v.fieldId] = v.value;
      }
    }
    for (const r of (
      deps as unknown as {
        rows: Array<{ cardId: string; total: number; open: number }>;
      }
    ).rows) {
      const c = cardsById.get(r.cardId);
      if (c) {
        c.blockedByCount = r.total;
        c.openBlockerCount = r.open;
      }
    }
    for (const r of (
      atts as unknown as { rows: Array<{ cardId: string; total: number }> }
    ).rows) {
      const c = cardsById.get(r.cardId);
      if (c) c.attachmentCount = r.total;
    }
  }
  for (const c of cardsById.values()) {
    c.customValues ??= {};
    c.attachmentCount ??= 0;
    c.blockedByCount ??= 0;
    c.openBlockerCount ??= 0;
  }
  return {
    ...board,
    role,
    customFields: fields.map((f) => ({
      id: f.id,
      boardId: f.boardId,
      name: f.name,
      type: f.type,
      options: f.options,
      position: f.position,
    })),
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
): Promise<{ cardIds: string[] }> {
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
  const insertedFields = template.customFields?.length
    ? await executor
        .insert(customFields)
        .values(
          template.customFields.map((f, i) => ({
            boardId,
            name: f.name,
            type: f.type,
            options: f.options ?? [],
            position: (i + 1) * 1024,
          })),
        )
        .returning({ id: customFields.id, name: customFields.name })
    : [];
  const fieldIdByName = new Map(insertedFields.map((f) => [f.name, f.id]));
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
              : rule.action.type === "archive"
                ? { type: "archive" as const }
                : (() => {
                    // Never map an unknown action to archive: an
                    // unrecognised rule is a hard error here (the
                    // import path drops it before this point).
                    throw new Error(
                      `Unknown template automation action: ${String(
                        (rule.action as { type?: unknown }).type,
                      )}`,
                    );
                  })(),
        enabled: rule.enabled ?? true,
        position: (index + 1) * 1024,
        createdBy,
      })),
    );
  }
  if (!includeSampleCards || template.sampleCards.length === 0)
    return { cardIds: [] };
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
  if (checklistValues.length) {
    // Default group per sample card with a flat checklist.
    for (const [index, card] of template.sampleCards.entries()) {
      if (!card.checklist.length) continue;
      const cardId = insertedCards[index]?.id;
      if (!cardId) continue;
      const [group] = await executor
        .insert(checklists)
        .values({ cardId, boardId, title: "Checklist", position: 1024 })
        .returning({ id: checklists.id });
      await executor.insert(checklistItems).values(
        card.checklist.map((title, itemIndex) => ({
          cardId,
          boardId,
          checklistId: group?.id ?? null,
          title,
          order: (itemIndex + 1) * 1024,
        })),
      );
    }
  }
  for (const [index, card] of template.sampleCards.entries()) {
    const cardId = insertedCards[index]?.id;
    if (!cardId) continue;
    let position = 2048;
    for (const groupDef of card.checklists ?? []) {
      const [group] = await executor
        .insert(checklists)
        .values({ cardId, boardId, title: groupDef.title, position })
        .returning({ id: checklists.id });
      position += 1024;
      if (groupDef.items.length)
        await executor.insert(checklistItems).values(
          groupDef.items.map((title, itemIndex) => ({
            cardId,
            boardId,
            checklistId: group?.id ?? null,
            title,
            order: (itemIndex + 1) * 1024,
          })),
        );
    }
    const values = Object.entries(card.customValues ?? {}).flatMap(
      ([name, value]) => {
        const fieldId = fieldIdByName.get(name);
        return fieldId ? [{ cardId, fieldId, boardId, value }] : [];
      },
    );
    if (values.length) await executor.insert(cardCustomValues).values(values);
  }
  const cardIdByTitle = new Map(
    template.sampleCards.map((card, index) => [
      card.title,
      insertedCards[index]?.id,
    ]),
  );
  const depValues = template.sampleCards.flatMap((card, index) => {
    const cardId = insertedCards[index]?.id;
    return (card.blockedByTitles ?? []).flatMap((title) => {
      const dependsOnCardId = cardIdByTitle.get(title);
      return cardId && dependsOnCardId && dependsOnCardId !== cardId
        ? [{ boardId, cardId, dependsOnCardId, createdBy }]
        : [];
    });
  });
  if (depValues.length)
    await executor
      .insert(cardDependencies)
      .values(depValues)
      .onConflictDoNothing();
  // Ids aligned with template.sampleCards, so import restoration
  // pairs comments/dates/links by identity, never by position in a
  // paginated snapshot.
  return { cardIds: insertedCards.map((card) => card.id) };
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
  const { board } = await createBoardForUserWithCardIds(userId, input);
  return board;
}

export async function createBoardForUserWithCardIds(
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
      .select({ id: users.id, demoExpiresAt: users.demoExpiresAt })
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
    if (account?.demoExpiresAt) {
      const [owned] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(boards)
        .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
        .where(eq(workspaces.ownerId, userId));
      if ((owned?.count ?? 0) >= DEMO_SANDBOX_MAX_BOARDS)
        throw new ApiError(
          403,
          "DEMO_SANDBOX_LIMIT",
          `Demo sandboxes hold at most ${DEMO_SANDBOX_MAX_BOARDS} boards. Delete one or sign in again for a fresh demo.`,
        );
      // The 500-card sandbox cap applies to every creation path —
      // blank/template boards, user templates and imports alike —
      // counting what the sandbox already holds plus what this
      // board would seed.
      const incomingCards =
        template && includeSampleCards ? template.sampleCards.length : 0;
      if (incomingCards > 0) {
        const [existingCards] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(cards)
          .innerJoin(columns, eq(columns.id, cards.columnId))
          .innerJoin(boards, eq(boards.id, columns.boardId))
          .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
          .where(eq(workspaces.ownerId, userId));
        if (
          (existingCards?.count ?? 0) + incomingCards >
          DEMO_SANDBOX_MAX_CARDS
        )
          throw new ApiError(
            403,
            "DEMO_SANDBOX_LIMIT",
            `Demo sandboxes hold at most ${DEMO_SANDBOX_MAX_CARDS} cards. Delete some or sign in again for a fresh demo.`,
          );
      }
    }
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
    const applied = template
      ? await applyBoardTemplate(
          tx,
          board.id,
          template,
          includeSampleCards,
          userId,
        )
      : { cardIds: [] as string[] };
    await recordBoardCreated(tx, {
      boardId: board.id,
      actorId: userId,
      name: input.name,
      template,
      includeSampleCards,
    });
    // The creation entry took seq 1; report the board as stored.
    return {
      board: { ...board, realtimeSeq: 1 },
      cardIds: applied.cardIds,
    };
  });
}
