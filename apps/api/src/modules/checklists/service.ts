import { and, asc, eq, sql } from "drizzle-orm";
import {
  can,
  CHECKLIST_MAX_ITEMS,
  checklistProgress,
  type ActivityEntry,
  type AutomationEffect,
  type AutomationEvent,
  type ChecklistItemRecord,
  type ChecklistState,
  type CreateChecklistItem,
  type MoveChecklistItem,
  type UpdateChecklistItem,
} from "@flowboard/shared";
import { db, type Executor } from "../../platform/db/index.js";
import {
  cards,
  checklists,
  checklistItems,
  columns,
  users,
} from "../../platform/db/schema.js";
import {
  archivedCardConflict,
  badRequest,
  conflict,
  forbidden,
  notFound,
} from "../../platform/errors.js";
import { getRole } from "../../platform/http/helpers.js";
import {
  finalizePendingMutations,
  type FinalizedMutation,
  type PendingMutation,
} from "../activity/service.js";
import { runAutomations } from "../automations/service.js";
import { placementOrder } from "../cards/service.js";

/**
 * Card checklists (Phase 3c): exactly one checklist per card.
 *
 * Reading needs board membership; writing needs the `update` action,
 * so viewers see progress and items (and can still comment) but can
 * never toggle, rename, reorder or delete. Every mutation locks the
 * card row first, serialising checklist writes per card so the
 * returned list/progress is exact, and returns the full list so
 * clients always hold current versions after a rebalance.
 *
 * Activity: create / complete / reopen / rename / delete record one
 * entry in the same transaction. Reordering deliberately records
 * nothing — it is arrangement, not progress, and a drag would spam
 * the timeline; the sequenced checklist.updated event still carries
 * the new order to every client. No-op updates record nothing and
 * publish nothing, exactly like no-op comment edits.
 */

type ItemRow = typeof checklistItems.$inferSelect;

async function listItems(
  executor: Executor,
  cardId: string,
): Promise<ChecklistItemRecord[]> {
  const rows = await executor
    .select({ item: checklistItems, doneByName: users.displayName })
    .from(checklistItems)
    .leftJoin(users, eq(users.id, checklistItems.doneBy))
    .where(eq(checklistItems.cardId, cardId))
    .orderBy(asc(checklistItems.order), asc(checklistItems.id));
  return rows.map(({ item, doneByName }) => toRecord(item, doneByName));
}

function toRecord(
  row: ItemRow,
  doneByName: string | null,
): ChecklistItemRecord {
  return {
    id: row.id,
    checklistId: row.checklistId,
    cardId: row.cardId,
    boardId: row.boardId,
    title: row.title,
    done: row.done,
    doneBy: row.doneBy,
    doneByName: row.done ? doneByName : null,
    doneAt: row.doneAt ? row.doneAt.toISOString() : null,
    order: row.order,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function listGroups(executor: Executor, cardId: string) {
  const rows = await executor
    .select()
    .from(checklists)
    .where(eq(checklists.cardId, cardId))
    .orderBy(asc(checklists.position), asc(checklists.id));
  return rows.map((r) => ({
    ...r,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }));
}
function toState(
  cardId: string,
  items: ChecklistItemRecord[],
  groups: ChecklistState["groups"] = [],
): ChecklistState {
  const progress = checklistProgress(items);
  return {
    cardId,
    groups,
    items,
    checklistDone: progress.done,
    checklistTotal: progress.total,
  };
}

interface CardContext {
  cardId: string;
  title: string;
  columnId: string;
}

/**
 * Locks the card row (serialising checklist writes per card) and
 * verifies it lives on the board.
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
      columnId: cards.columnId,
      archivedAt: cards.archivedAt,
      columnArchivedAt: columns.archivedAt,
    })
    .from(cards)
    .innerJoin(columns, eq(cards.columnId, columns.id))
    .where(and(eq(cards.id, cardId), eq(columns.boardId, boardId)))
    .limit(1)
    .for("update", { of: cards });
  if (!card) throw notFound("Card not found");
  // Archived cards are read-only: progress stays readable
  // (getChecklist) but items cannot change until restored.
  if (card.archivedAt || card.columnArchivedAt) throw archivedCardConflict();
  return { cardId: card.id, title: card.title, columnId: card.columnId };
}

async function requireUpdateRole(
  executor: Executor,
  actorId: string,
  boardId: string,
): Promise<void> {
  const role = await getRole(executor, actorId, boardId);
  if (!can(role, "update")) throw forbidden("Board access denied");
}

async function lockItem(
  executor: Executor,
  boardId: string,
  cardId: string,
  itemId: string,
): Promise<ItemRow> {
  const [item] = await executor
    .select()
    .from(checklistItems)
    .where(
      and(
        eq(checklistItems.id, itemId),
        eq(checklistItems.cardId, cardId),
        eq(checklistItems.boardId, boardId),
      ),
    )
    .limit(1)
    .for("update");
  if (!item) throw notFound("Checklist item not found");
  return item;
}

export async function getChecklist(
  boardId: string,
  cardId: string,
): Promise<ChecklistState> {
  const [card] = await db
    .select({ id: cards.id })
    .from(cards)
    .innerJoin(columns, eq(cards.columnId, columns.id))
    .where(and(eq(cards.id, cardId), eq(columns.boardId, boardId)))
    .limit(1);
  if (!card) throw notFound("Card not found");
  return toState(
    cardId,
    await listItems(db, cardId),
    await listGroups(db, cardId),
  );
}

export interface ChecklistMutationResult {
  state: ChecklistState;
  item: ChecklistItemRecord | null;
  /** Null for a no-op update: no event, no activity. */
  seq: number | null;
  activity: ActivityEntry | null;
  /** Every sequenced event of this mutation, automation effects included. */
  events: FinalizedMutation[];
  /** What automation rules did, for the triggerer's toast. */
  automations: AutomationEffect[];
}

/**
 * The automation trigger for a checklist transition, if any:
 * completing fires when the list crosses incomplete -> complete,
 * reopening on complete -> incomplete (including emptying it).
 * Edits that do not cross the line never fire.
 */
function checklistTransition(
  before: { done: boolean }[],
  after: { done: boolean }[],
): AutomationEvent | null {
  const was = checklistProgress(before).complete;
  const is = checklistProgress(after).complete;
  if (!was && is) return { type: "checklist.completed" };
  if (was && !is) return { type: "checklist.reopened" };
  return null;
}

async function finishMutation(
  tx: Executor,
  input: {
    boardId: string;
    card: CardContext;
    actorId: string;
    itemId: string;
    itemTitle: string;
    previousItemTitle?: string;
    action:
      | "checklist.created"
      | "checklist.completed"
      | "checklist.reopened"
      | "checklist.updated"
      | "checklist.deleted"
      | null;
    /** Checklist state before the mutation, for transition triggers. */
    beforeItems?: { done: boolean }[];
  },
): Promise<ChecklistMutationResult> {
  const items = await listItems(tx, input.card.cardId);
  const state = toState(
    input.card.cardId,
    items,
    await listGroups(tx, input.card.cardId),
  );
  const item = items.find((entry) => entry.id === input.itemId) ?? null;
  const pending: PendingMutation[] = [
    {
      event: {
        type: "checklist.updated",
        cardId: state.cardId,
        groups: state.groups,
        items: state.items,
        checklistDone: state.checklistDone,
        checklistTotal: state.checklistTotal,
      },
      // Reorder records no activity (see header); every other
      // mutation carries its entry right after the event.
      ...(input.action
        ? {
            activity: {
              boardId: input.boardId,
              actorId: input.actorId,
              entityType: "checklist" as const,
              entityId: input.itemId,
              action: input.action,
              metadata: {
                title: input.card.title,
                cardId: input.card.cardId,
                itemId: input.itemId,
                itemTitle: input.itemTitle,
                previousItemTitle: input.previousItemTitle ?? null,
                checklistDone: state.checklistDone,
                checklistTotal: state.checklistTotal,
              },
            },
          }
        : {}),
    },
  ];
  // Phase 3f: a completion/reopening transition runs the board's
  // rules in this same transaction; their effects follow the
  // checklist event in one gapless sequence block.
  const trigger = input.beforeItems
    ? checklistTransition(input.beforeItems, items)
    : null;
  let automations: AutomationEffect[] = [];
  if (trigger) {
    const run = await runAutomations(tx, {
      boardId: input.boardId,
      actorId: input.actorId,
      cardId: input.card.cardId,
      event: trigger,
    });
    pending.push(...run.pending);
    automations = run.effects;
  }
  const events = await finalizePendingMutations(tx, input.boardId, pending);
  return {
    state,
    item,
    seq: events[0]?.seq ?? null,
    activity: events[0]?.activity ?? null,
    events,
    automations,
  };
}

export async function createChecklistItem(
  boardId: string,
  cardId: string,
  actorId: string,
  input: CreateChecklistItem,
): Promise<ChecklistMutationResult> {
  return db.transaction(async (tx) => {
    await requireUpdateRole(tx, actorId, boardId);
    const card = await lockCard(tx, boardId, cardId);
    const beforeItems = await listItems(tx, cardId);
    const [countRow] = await tx
      .select({
        count: sql<number>`count(*)::int`,
        max: sql<number | null>`max(${checklistItems.order})`,
      })
      .from(checklistItems)
      .where(eq(checklistItems.cardId, cardId));
    if ((countRow?.count ?? 0) >= CHECKLIST_MAX_ITEMS)
      throw badRequest(
        `This checklist is full (${CHECKLIST_MAX_ITEMS} items max)`,
      );
    let checklistId = input.checklistId ?? null;
    if (checklistId) {
      const [group] = await tx
        .select({ id: checklists.id })
        .from(checklists)
        .where(
          and(
            eq(checklists.id, checklistId),
            eq(checklists.cardId, cardId),
            eq(checklists.boardId, boardId),
          ),
        )
        .limit(1);
      if (!group) throw badRequest("Checklist group not found");
    } else {
      const groups = await listGroups(tx, cardId);
      checklistId = groups[0]?.id ?? null;
      if (!checklistId) {
        const [group] = await tx
          .insert(checklists)
          .values({ cardId, boardId, title: "Checklist", position: 1024 })
          .returning({ id: checklists.id });
        checklistId = group?.id ?? null;
      }
    }
    const [row] = await tx
      .insert(checklistItems)
      .values({
        cardId,
        boardId,
        checklistId,
        title: input.title,
        order: (countRow?.max ?? 0) + 1024,
      })
      .returning();
    if (!row) throw new Error("Could not create checklist item");
    return finishMutation(tx, {
      boardId,
      card,
      actorId,
      itemId: row.id,
      itemTitle: row.title,
      action: "checklist.created",
      beforeItems,
    });
  });
}

/**
 * Bulk create is all-or-nothing: the whole batch is validated
 * against the per-card cap inside one transaction, so a paste
 * that would overflow the checklist inserts nothing instead of
 * landing partially and then failing.
 */
export async function createChecklistItemsBulk(
  boardId: string,
  cardId: string,
  actorId: string,
  titles: string[],
): Promise<ChecklistMutationResult> {
  return db.transaction(async (tx) => {
    await requireUpdateRole(tx, actorId, boardId);
    const card = await lockCard(tx, boardId, cardId);
    const beforeItems = await listItems(tx, cardId);
    if (beforeItems.length + titles.length > CHECKLIST_MAX_ITEMS)
      throw badRequest(
        `This checklist is full (${CHECKLIST_MAX_ITEMS} items max)`,
      );
    const groups = await listGroups(tx, cardId);
    let checklistId = groups[0]?.id ?? null;
    if (!checklistId) {
      const [group] = await tx
        .insert(checklists)
        .values({ cardId, boardId, title: "Checklist", position: 1024 })
        .returning({ id: checklists.id });
      checklistId = group?.id ?? null;
    }
    const [countRow] = await tx
      .select({ max: sql<number | null>`max(${checklistItems.order})` })
      .from(checklistItems)
      .where(eq(checklistItems.cardId, cardId));
    let order = countRow?.max ?? 0;
    let lastId = "";
    for (const title of titles) {
      order += 1024;
      const [row] = await tx
        .insert(checklistItems)
        .values({ cardId, boardId, checklistId, title, order })
        .returning({ id: checklistItems.id });
      if (!row) throw new Error("Could not create checklist item");
      lastId = row.id;
    }
    return finishMutation(tx, {
      boardId,
      card,
      actorId,
      itemId: lastId,
      itemTitle: titles[titles.length - 1] ?? "",
      action: "checklist.created",
      beforeItems,
    });
  });
}

export async function updateChecklistItem(
  boardId: string,
  cardId: string,
  itemId: string,
  actorId: string,
  input: UpdateChecklistItem,
): Promise<ChecklistMutationResult> {
  return db.transaction(async (tx) => {
    await requireUpdateRole(tx, actorId, boardId);
    const card = await lockCard(tx, boardId, cardId);
    const beforeItems = await listItems(tx, cardId);
    const existing = await lockItem(tx, boardId, cardId, itemId);
    if (existing.version !== input.version)
      throw conflict(
        "Checklist item was modified by someone else; reload the card",
      );
    const titleChanged =
      input.title !== undefined && input.title !== existing.title;
    const doneChanged =
      input.done !== undefined && input.done !== existing.done;
    if (!titleChanged && !doneChanged) {
      const items = await listItems(tx, cardId);
      return {
        state: toState(cardId, items, await listGroups(tx, cardId)),
        item: items.find((entry) => entry.id === itemId) ?? null,
        seq: null,
        activity: null,
        events: [],
        automations: [],
      };
    }
    const now = new Date();
    const [row] = await tx
      .update(checklistItems)
      .set({
        ...(titleChanged ? { title: input.title } : {}),
        ...(doneChanged
          ? input.done
            ? { done: true, doneBy: actorId, doneAt: now }
            : { done: false, doneBy: null, doneAt: null }
          : {}),
        version: input.version + 1,
        updatedAt: now,
      })
      .where(
        and(
          eq(checklistItems.id, itemId),
          eq(checklistItems.version, input.version),
        ),
      )
      .returning();
    if (!row)
      throw conflict(
        "Checklist item was modified by someone else; reload the card",
      );
    // One entry per mutation: a toggle that also renames reads as the
    // toggle (progress is the story), with both titles in metadata.
    return finishMutation(tx, {
      boardId,
      card,
      actorId,
      itemId,
      itemTitle: row.title,
      previousItemTitle: titleChanged ? existing.title : undefined,
      action: doneChanged
        ? row.done
          ? "checklist.completed"
          : "checklist.reopened"
        : "checklist.updated",
      beforeItems,
    });
  });
}

export async function deleteChecklistItem(
  boardId: string,
  cardId: string,
  itemId: string,
  actorId: string,
): Promise<ChecklistMutationResult> {
  return db.transaction(async (tx) => {
    await requireUpdateRole(tx, actorId, boardId);
    const card = await lockCard(tx, boardId, cardId);
    const beforeItems = await listItems(tx, cardId);
    const existing = await lockItem(tx, boardId, cardId, itemId);
    await tx.delete(checklistItems).where(eq(checklistItems.id, itemId));
    return finishMutation(tx, {
      boardId,
      card,
      actorId,
      itemId,
      itemTitle: existing.title,
      action: "checklist.deleted",
      beforeItems,
    });
  });
}

export async function moveChecklistItem(
  boardId: string,
  cardId: string,
  itemId: string,
  actorId: string,
  input: MoveChecklistItem,
): Promise<ChecklistMutationResult> {
  return db.transaction(async (tx) => {
    await requireUpdateRole(tx, actorId, boardId);
    const card = await lockCard(tx, boardId, cardId);
    const existing = await lockItem(tx, boardId, cardId, itemId);
    if (existing.version !== input.version)
      throw conflict(
        "Checklist item was modified by someone else; reload the card",
      );
    const siblings = (
      await tx
        .select({ id: checklistItems.id, order: checklistItems.order })
        .from(checklistItems)
        .where(eq(checklistItems.cardId, cardId))
        .orderBy(asc(checklistItems.order), asc(checklistItems.id))
    ).filter((item) => item.id !== itemId);

    let order = placementOrder(
      siblings,
      input.beforeItemId,
      input.afterItemId,
      "checklist item",
    );
    if (order === null) {
      // Gap exhausted: rebalance siblings to even spacing (bumping
      // their versions, like card/column rebalances) and retry.
      const rebalanced = siblings.map((item, index) => ({
        ...item,
        order: (index + 1) * 1024,
      }));
      for (const item of rebalanced)
        await tx
          .update(checklistItems)
          .set({
            order: item.order,
            version: sql`${checklistItems.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(checklistItems.id, item.id));
      order = placementOrder(
        rebalanced,
        input.beforeItemId,
        input.afterItemId,
        "checklist item",
      );
      if (order === null) throw conflict("Could not place the checklist item");
    }

    const [row] = await tx
      .update(checklistItems)
      .set({ order, version: input.version + 1, updatedAt: new Date() })
      .where(
        and(
          eq(checklistItems.id, itemId),
          eq(checklistItems.version, input.version),
        ),
      )
      .returning();
    if (!row)
      throw conflict(
        "Checklist item was modified by someone else; reload the card",
      );
    return finishMutation(tx, {
      boardId,
      card,
      actorId,
      itemId,
      itemTitle: row.title,
      action: null,
    });
  });
}
