import { and, asc, eq, isNull, sql } from "drizzle-orm";
import {
  AUTOMATION_MAX_CHAIN,
  AUTOMATION_MAX_PER_BOARD,
  automationMatches,
  automationReferences,
  describeAutomation,
  type AutomationEffect,
  type AutomationEvent,
  type AutomationInput,
  type AutomationNames,
  type AutomationPatch,
  type AutomationRecord,
} from "@flowboard/shared";
import { db, type Executor } from "../../platform/db/index.js";
import {
  boardAutomations,
  boardLabels,
  boards,
  cardButtons,
  cardLabels,
  cards,
  columns,
  memberships,
  users,
  webhooks,
} from "../../platform/db/schema.js";
import { badRequest, notFound } from "../../platform/errors.js";
import {
  finalizePendingMutations,
  type FinalizedMutation,
  type PendingMutation,
} from "../activity/service.js";
import {
  placementOrder,
  withLabels,
  type CardWithLabels,
} from "../cards/service.js";

/**
 * Board automations (Phase 3f): "when X, do Y" rules per board.
 *
 * Execution runs on the server inside the SAME transaction as the
 * mutation that triggered it — checklist toggle, card move, card
 * creation — so the trigger and every automation effect commit or
 * roll back together. There is no queue and no eventual magic: the
 * response to the person who triggered it lists what the rules did
 * (for the toast), every effect is a sequenced realtime event plus
 * an activity entry naming the rule, and other clients apply the
 * effects incrementally like any other edit.
 *
 * Anti-loop contract (documented in docs/features.md):
 * - Rules evaluate in deterministic order: position (creation
 *   order), then created_at, then id.
 * - Each rule fires at most once per originating mutation, so a rule
 *   never triggers itself and two rules cannot ping-pong a card.
 * - At most AUTOMATION_MAX_CHAIN actions run per mutation; further
 *   matches are dropped, not queued.
 * - No-op actions (already in that column / already assigned /
 *   label already present) do not fire, which makes replays and
 *   overlapping rules idempotent.
 * - A rule whose column/label/person disappeared (or whose column
 *   was archived) switches itself off with a reason the panel
 *   shows; the original mutation still succeeds.
 */

type RuleRow = typeof boardAutomations.$inferSelect;

export function toAutomationRecord(row: RuleRow): AutomationRecord {
  return {
    id: row.id,
    boardId: row.boardId,
    trigger: row.trigger,
    conditions: row.conditions,
    action: row.action,
    enabled: row.enabled,
    disabledReason: row.disabledReason,
    position: row.position,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

interface BoardContext {
  columns: Map<string, { name: string; archived: boolean }>;
  labels: Map<string, string>;
  members: Map<string, string>;
}

async function loadBoardContext(
  executor: Executor,
  boardId: string,
): Promise<BoardContext> {
  const columnRows = await executor
    .select({
      id: columns.id,
      name: columns.name,
      archivedAt: columns.archivedAt,
    })
    .from(columns)
    .where(eq(columns.boardId, boardId));
  const labelRows = await executor
    .select({ id: boardLabels.id, name: boardLabels.name })
    .from(boardLabels)
    .where(eq(boardLabels.boardId, boardId));
  const memberRows = await executor
    .select({ id: users.id, displayName: users.displayName })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.boardId, boardId));
  return {
    columns: new Map(
      columnRows.map((row) => [
        row.id,
        { name: row.name, archived: row.archivedAt !== null },
      ]),
    ),
    labels: new Map(labelRows.map((row) => [row.id, row.name])),
    members: new Map(memberRows.map((row) => [row.id, row.displayName])),
  };
}

function namesOf(context: BoardContext): AutomationNames {
  return {
    columns: new Map(
      [...context.columns].map(([id, column]) => [id, column.name]),
    ),
    labels: context.labels,
    members: context.members,
  };
}

/**
 * The first broken reference in a rule, as a sentence for the panel,
 * or null when every reference still resolves on this board.
 */
function brokenReason(
  rule: Pick<RuleRow, "trigger" | "conditions" | "action">,
  context: BoardContext,
): string | null {
  const refs = automationReferences(rule);
  for (const columnId of refs.columnIds) {
    const column = context.columns.get(columnId);
    if (!column) return "A column this rule uses no longer exists.";
    if (column.archived)
      return `Column “${column.name}” was archived. Restore it, then switch the rule back on.`;
  }
  for (const labelId of refs.labelIds)
    if (!context.labels.has(labelId))
      return "A label this rule uses no longer exists.";
  for (const userId of refs.userIds)
    if (!context.members.has(userId))
      return "The person this rule assigns is no longer on the board.";
  return null;
}

async function loadRules(
  executor: Executor,
  boardId: string,
): Promise<RuleRow[]> {
  return executor
    .select()
    .from(boardAutomations)
    .where(eq(boardAutomations.boardId, boardId))
    .orderBy(
      asc(boardAutomations.position),
      asc(boardAutomations.createdAt),
      asc(boardAutomations.id),
    );
}

/**
 * Switches off enabled rules with broken references, collecting the
 * realtime/activity entries that announce it. Runs at the start of
 * every automation evaluation and when the panel lists rules, so a
 * dead reference is surfaced promptly and never breaks a mutation.
 */
async function disableBrokenRules(
  executor: Executor,
  boardId: string,
  actorId: string,
  rules: RuleRow[],
  context: BoardContext,
): Promise<{ rules: RuleRow[]; pending: PendingMutation[] }> {
  const pending: PendingMutation[] = [];
  const next: RuleRow[] = [];
  for (const rule of rules) {
    if (!rule.enabled) {
      next.push(rule);
      continue;
    }
    const reason = brokenReason(rule, context);
    if (!reason) {
      next.push(rule);
      continue;
    }
    const [updated] = await executor
      .update(boardAutomations)
      .set({ enabled: false, disabledReason: reason, updatedAt: new Date() })
      .where(eq(boardAutomations.id, rule.id))
      .returning();
    const disabled = updated ?? {
      ...rule,
      enabled: false,
      disabledReason: reason,
    };
    next.push(disabled);
    pending.push({
      event: {
        type: "automation.updated",
        automation: toAutomationRecord(disabled),
      },
      activity: {
        boardId,
        actorId,
        entityType: "automation",
        entityId: rule.id,
        action: "automation.disabled",
        metadata: {
          ruleId: rule.id,
          rule: describeAutomation(rule, namesOf(context)),
          reason,
        },
      },
    });
  }
  return { rules: next, pending };
}

/**
 * Member management seam: when a person leaves or is removed, every
 * enabled rule that would assign cards to them switches off in the
 * same transaction, with the same reason and activity shape the
 * engine itself uses for a broken reference (Phase 3f) — promptly,
 * not whenever the next mutation happens to evaluate rules. The
 * departing member's name is injected into the naming context so the
 * activity snapshot still reads "assign it to <name>" after their
 * membership row is gone. Returns pending mutations for the caller
 * to sequence with the member event as one consecutive block.
 */
export async function disableAssignRulesForMember(
  executor: Executor,
  boardId: string,
  actorId: string,
  userId: string,
  displayName: string,
): Promise<PendingMutation[]> {
  const context = await loadBoardContext(executor, boardId);
  context.members.set(userId, displayName);
  const rules = await loadRules(executor, boardId);
  const pending: PendingMutation[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (rule.action.type !== "assign" || rule.action.userId !== userId)
      continue;
    const reason = "The person this rule assigns is no longer on the board.";
    const [updated] = await executor
      .update(boardAutomations)
      .set({ enabled: false, disabledReason: reason, updatedAt: new Date() })
      .where(eq(boardAutomations.id, rule.id))
      .returning();
    const disabled = updated ?? {
      ...rule,
      enabled: false,
      disabledReason: reason,
    };
    pending.push({
      event: {
        type: "automation.updated",
        automation: toAutomationRecord(disabled),
      },
      activity: {
        boardId,
        actorId,
        entityType: "automation",
        entityId: rule.id,
        action: "automation.disabled",
        metadata: {
          ruleId: rule.id,
          rule: describeAutomation(rule, namesOf(context)),
          reason,
        },
      },
    });
  }
  return pending;
}

/**
 * Creator-artifact cleanup for membership loss: automations,
 * webhooks and card buttons must not keep acting for someone who
 * left, was removed, was demoted to viewer, or handed ownership
 * over. Webhooks exfiltrate board activity, so the outgoing
 * owner's are switched off at transfer even though they stay on as
 * editor; automations/card buttons only need editor, so they are
 * switched off (automations) or removed (card buttons have no
 * enabled flag) when their creator stops being editor/owner.
 * Runs inside the caller's transaction; returns the automation
 * pending mutations to sequence with the membership event.
 */
export async function disableDepartedCreatorArtifacts(
  executor: Executor,
  input: {
    boardId: string;
    actorId: string;
    userId: string;
    displayName: string;
    webhooks: boolean;
    automations: boolean;
    cardButtons: boolean;
  },
): Promise<PendingMutation[]> {
  if (input.webhooks)
    await executor
      .update(webhooks)
      .set({ enabled: false, updatedAt: new Date() })
      .where(
        and(
          eq(webhooks.boardId, input.boardId),
          eq(webhooks.createdBy, input.userId),
          eq(webhooks.enabled, true),
        ),
      );
  if (input.cardButtons)
    await executor
      .delete(cardButtons)
      .where(
        and(
          eq(cardButtons.boardId, input.boardId),
          eq(cardButtons.createdBy, input.userId),
        ),
      );
  if (!input.automations) return [];
  const context = await loadBoardContext(executor, input.boardId);
  context.members.set(input.userId, input.displayName);
  const rules = await loadRules(executor, input.boardId);
  const pending: PendingMutation[] = [];
  for (const rule of rules) {
    if (!rule.enabled || rule.createdBy !== input.userId) continue;
    const reason =
      "The person who created this rule is no longer an editor on the board.";
    const [updated] = await executor
      .update(boardAutomations)
      .set({ enabled: false, disabledReason: reason, updatedAt: new Date() })
      .where(eq(boardAutomations.id, rule.id))
      .returning();
    const disabled = updated ?? {
      ...rule,
      enabled: false,
      disabledReason: reason,
    };
    pending.push({
      event: {
        type: "automation.updated",
        automation: toAutomationRecord(disabled),
      },
      activity: {
        boardId: input.boardId,
        actorId: input.actorId,
        entityType: "automation",
        entityId: rule.id,
        action: "automation.disabled",
        metadata: {
          ruleId: rule.id,
          rule: describeAutomation(rule, namesOf(context)),
          reason,
        },
      },
    });
  }
  return pending;
}

export interface AutomationListResult {
  automations: AutomationRecord[];
  /** Events for rules this listing had to switch off (usually none). */
  events: FinalizedMutation[];
}

export async function listAutomations(
  boardId: string,
  actorId: string,
  options: { cleanup?: boolean } = {},
): Promise<AutomationListResult> {
  // A read must not mutate or attribute activity: viewers listing
  // rules get them exactly as stored. Broken-reference cleanup
  // runs for editors/owners listing, and on every automation
  // evaluation during a write.
  if (!options.cleanup) {
    const rules = await loadRules(db, boardId);
    return { automations: rules.map(toAutomationRecord), events: [] };
  }
  return db.transaction(async (tx) => {
    const context = await loadBoardContext(tx, boardId);
    const { rules, pending } = await disableBrokenRules(
      tx,
      boardId,
      actorId,
      await loadRules(tx, boardId),
      context,
    );
    const events = await finalizePendingMutations(tx, boardId, pending);
    return { automations: rules.map(toAutomationRecord), events };
  });
}

function assertReferencesValid(
  input: Pick<AutomationInput, "trigger" | "conditions" | "action">,
  context: BoardContext,
): void {
  const reason = brokenReason(input, context);
  if (reason)
    throw badRequest(
      "This rule points at a column, label or person that is not available on this board",
    );
}

export interface AutomationMutationResult {
  automation: AutomationRecord;
  events: FinalizedMutation[];
}

export async function createAutomation(
  boardId: string,
  actorId: string,
  input: AutomationInput,
): Promise<AutomationMutationResult> {
  return db.transaction(async (tx) => {
    // Lock the board row so the per-board cap is exact under
    // concurrent creates (same serialisation point as seq allocation).
    const [board] = await tx
      .select({ id: boards.id })
      .from(boards)
      .where(eq(boards.id, boardId))
      .limit(1)
      .for("update");
    if (!board) throw notFound("Board not found");
    const [countRow] = await tx
      .select({
        count: sql<number>`count(*)::int`,
        max: sql<number | null>`max(${boardAutomations.position})`,
      })
      .from(boardAutomations)
      .where(eq(boardAutomations.boardId, boardId));
    if ((countRow?.count ?? 0) >= AUTOMATION_MAX_PER_BOARD)
      throw badRequest(
        `This board already has ${AUTOMATION_MAX_PER_BOARD} automation rules (the maximum)`,
      );
    const context = await loadBoardContext(tx, boardId);
    assertReferencesValid(input, context);
    const [row] = await tx
      .insert(boardAutomations)
      .values({
        boardId,
        trigger: input.trigger,
        conditions: input.conditions,
        action: input.action,
        enabled: input.enabled,
        position: (countRow?.max ?? 0) + 1024,
        createdBy: actorId,
      })
      .returning();
    if (!row) throw new Error("Could not create automation rule");
    const automation = toAutomationRecord(row);
    const events = await finalizePendingMutations(tx, boardId, [
      {
        event: { type: "automation.created", automation },
        activity: {
          boardId,
          actorId,
          entityType: "automation",
          entityId: row.id,
          action: "automation.created",
          metadata: {
            ruleId: row.id,
            rule: describeAutomation(row, namesOf(context)),
          },
        },
      },
    ]);
    return { automation, events };
  });
}

export async function updateAutomation(
  boardId: string,
  automationId: string,
  actorId: string,
  patch: AutomationPatch,
): Promise<AutomationMutationResult> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(boardAutomations)
      .where(
        and(
          eq(boardAutomations.id, automationId),
          eq(boardAutomations.boardId, boardId),
        ),
      )
      .limit(1)
      .for("update");
    if (!existing) throw notFound("Automation rule not found");
    const merged = {
      trigger: patch.trigger ?? existing.trigger,
      conditions: patch.conditions ?? existing.conditions,
      action: patch.action ?? existing.action,
      enabled: patch.enabled ?? existing.enabled,
    };
    const context = await loadBoardContext(tx, boardId);
    // Switching a rule on (or pointing it somewhere new) requires
    // references that resolve today; switching it off never does.
    if (merged.enabled) assertReferencesValid(merged, context);
    const [row] = await tx
      .update(boardAutomations)
      .set({
        ...merged,
        // A manual edit/toggle supersedes the engine's reason: the
        // rule is now exactly as its editor left it.
        disabledReason: null,
        updatedAt: new Date(),
      })
      .where(eq(boardAutomations.id, automationId))
      .returning();
    if (!row) throw notFound("Automation rule not found");
    const automation = toAutomationRecord(row);
    const events = await finalizePendingMutations(tx, boardId, [
      {
        event: { type: "automation.updated", automation },
        activity: {
          boardId,
          actorId,
          entityType: "automation",
          entityId: row.id,
          action: "automation.updated",
          metadata: {
            ruleId: row.id,
            rule: describeAutomation(row, namesOf(context)),
            enabled: row.enabled,
          },
        },
      },
    ]);
    return { automation, events };
  });
}

export async function deleteAutomation(
  boardId: string,
  automationId: string,
  actorId: string,
): Promise<{ events: FinalizedMutation[] }> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(boardAutomations)
      .where(
        and(
          eq(boardAutomations.id, automationId),
          eq(boardAutomations.boardId, boardId),
        ),
      )
      .limit(1)
      .for("update");
    if (!existing) throw notFound("Automation rule not found");
    const context = await loadBoardContext(tx, boardId);
    await tx
      .delete(boardAutomations)
      .where(eq(boardAutomations.id, automationId));
    const events = await finalizePendingMutations(tx, boardId, [
      {
        event: { type: "automation.deleted", automationId },
        activity: {
          boardId,
          actorId,
          entityType: "automation",
          entityId: automationId,
          action: "automation.deleted",
          metadata: {
            ruleId: automationId,
            rule: describeAutomation(existing, namesOf(context)),
          },
        },
      },
    ]);
    return { events };
  });
}

export interface AutomationRunResult {
  pending: PendingMutation[];
  effects: AutomationEffect[];
  /** The card after all effects; null when nothing fired. */
  card: CardWithLabels | null;
  archived: boolean;
}

interface CardState {
  id: string;
  title: string;
  columnId: string;
  assigneeId: string | null;
  archivedAt: Date | null;
  labelIds: string[];
}

async function loadCardState(
  executor: Executor,
  cardId: string,
): Promise<CardState | null> {
  const [card] = await executor
    .select({
      id: cards.id,
      title: cards.title,
      columnId: cards.columnId,
      assigneeId: cards.assigneeId,
      archivedAt: cards.archivedAt,
    })
    .from(cards)
    .where(eq(cards.id, cardId))
    .limit(1)
    .for("update");
  if (!card) return null;
  const labelRows = await executor
    .select({ labelId: cardLabels.labelId })
    .from(cardLabels)
    .where(eq(cardLabels.cardId, cardId));
  return { ...card, labelIds: labelRows.map((row) => row.labelId) };
}

async function destinationOrdering(
  executor: Executor,
  columnId: string,
): Promise<
  Array<{ cardId: string; columnId: string; order: number; version: number }>
> {
  return (
    await executor
      .select({
        cardId: cards.id,
        columnId: cards.columnId,
        order: cards.order,
        version: cards.version,
      })
      .from(cards)
      .where(and(eq(cards.columnId, columnId), isNull(cards.archivedAt)))
      .orderBy(asc(cards.order), asc(cards.id))
  ).map((row) => ({ ...row }));
}

/**
 * Runs every rule that matches the originating event (plus events
 * chained from automation moves) against one card, inside the
 * caller's transaction. Returns pending realtime/activity entries
 * for the caller to finalise after its own mutation entry, so the
 * whole cascade is one consecutive, gapless sequence block.
 */
export async function runAutomations(
  executor: Executor,
  input: {
    boardId: string;
    actorId: string;
    cardId: string;
    event: AutomationEvent;
  },
): Promise<AutomationRunResult> {
  const { boardId, actorId, cardId } = input;
  const context = await loadBoardContext(executor, boardId);
  const { rules, pending } = await disableBrokenRules(
    executor,
    boardId,
    actorId,
    await loadRules(executor, boardId),
    context,
  );
  const active = rules.filter((rule) => rule.enabled);
  const effects: AutomationEffect[] = [];
  let finalCard: CardWithLabels | null = null;
  let archived = false;
  if (active.length === 0) return { pending, effects, card: null, archived };

  const names = namesOf(context);
  const fired = new Set<string>();
  const queue: AutomationEvent[] = [input.event];
  let actionsRun = 0;

  while (queue.length > 0 && actionsRun < AUTOMATION_MAX_CHAIN && !archived) {
    const event = queue.shift() as AutomationEvent;
    for (const rule of active) {
      if (actionsRun >= AUTOMATION_MAX_CHAIN || archived) break;
      if (fired.has(rule.id)) continue;
      // Fresh state per rule: conditions and no-op checks see every
      // earlier action in the chain, never a stale snapshot.
      const state = await loadCardState(executor, cardId);
      if (!state || state.archivedAt) {
        archived = archived || Boolean(state?.archivedAt);
        break;
      }
      if (!automationMatches(rule, event, state)) continue;
      const action = rule.action;
      const sentence = describeAutomation(rule, names);
      const baseMetadata = {
        title: state.title,
        cardId,
        ruleId: rule.id,
        rule: sentence,
      };

      if (action.type === "move") {
        if (state.columnId === action.columnId) continue; // no-op
        const siblings = (
          await executor
            .select({ id: cards.id, order: cards.order })
            .from(cards)
            .where(
              and(
                eq(cards.columnId, action.columnId),
                isNull(cards.archivedAt),
              ),
            )
            .orderBy(asc(cards.order), asc(cards.id))
        ).filter((item) => item.id !== cardId);
        const beforeId =
          action.position === "top" ? (siblings[0]?.id ?? null) : null;
        let order = placementOrder(siblings, beforeId, null, "card");
        if (order === null) {
          const rebalanced = siblings.map((item, index) => ({
            ...item,
            order: (index + 1) * 1024,
          }));
          for (const item of rebalanced)
            await executor
              .update(cards)
              .set({
                order: item.order,
                version: sql`${cards.version} + 1`,
                updatedAt: new Date(),
              })
              .where(eq(cards.id, item.id));
          order = placementOrder(
            rebalanced,
            action.position === "top" ? (rebalanced[0]?.id ?? null) : null,
            null,
            "card",
          );
          if (order === null) continue;
        }
        const [updated] = await executor
          .update(cards)
          .set({
            columnId: action.columnId,
            order,
            version: sql`${cards.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(cards.id, cardId))
          .returning();
        if (!updated) continue;
        finalCard = await withLabels(executor, updated);
        const fromName =
          context.columns.get(state.columnId)?.name ?? "its column";
        const toName =
          context.columns.get(action.columnId)?.name ?? "another column";
        pending.push({
          event: {
            type: "card.moved",
            card: finalCard,
            ordering: await destinationOrdering(executor, action.columnId),
          },
          activity: {
            boardId,
            actorId,
            entityType: "automation",
            entityId: rule.id,
            action: "automation.moved",
            metadata: {
              ...baseMetadata,
              detail: `from ${fromName} to ${toName}`,
              fromColumnId: state.columnId,
              fromColumnName: fromName,
              toColumnId: action.columnId,
              toColumnName: toName,
            },
          },
        });
        effects.push({
          ruleId: rule.id,
          cardId,
          action,
          message: `Automation moved “${state.title}” to ${toName}.`,
        });
        queue.push({ type: "card.entered_column", columnId: action.columnId });
      } else if (action.type === "assign") {
        if (state.assigneeId === action.userId) continue; // no-op
        const [updated] = await executor
          .update(cards)
          .set({
            assigneeId: action.userId,
            version: sql`${cards.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(cards.id, cardId))
          .returning();
        if (!updated) continue;
        finalCard = await withLabels(executor, updated);
        const memberName = context.members.get(action.userId) ?? "a teammate";
        pending.push({
          event: { type: "card.updated", card: finalCard },
          activity: {
            boardId,
            actorId,
            entityType: "automation",
            entityId: rule.id,
            action: "automation.assigned",
            metadata: {
              ...baseMetadata,
              detail: `to ${memberName}`,
              assigneeName: memberName,
            },
          },
        });
        effects.push({
          ruleId: rule.id,
          cardId,
          action,
          message: `Automation assigned “${state.title}” to ${memberName}.`,
        });
      } else if (action.type === "add_label") {
        if (state.labelIds.includes(action.labelId)) continue; // no-op
        await executor
          .insert(cardLabels)
          .values({ cardId, labelId: action.labelId })
          .onConflictDoNothing();
        const [updated] = await executor
          .update(cards)
          .set({
            version: sql`${cards.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(cards.id, cardId))
          .returning();
        if (!updated) continue;
        finalCard = await withLabels(executor, updated);
        const labelName = context.labels.get(action.labelId) ?? "a label";
        pending.push({
          event: { type: "card.updated", card: finalCard },
          activity: {
            boardId,
            actorId,
            entityType: "automation",
            entityId: rule.id,
            action: "automation.labeled",
            metadata: {
              ...baseMetadata,
              detail: `with the ${labelName} label`,
              labelName,
            },
          },
        });
        effects.push({
          ruleId: rule.id,
          cardId,
          action,
          message: `Automation added the ${labelName} label to “${state.title}”.`,
        });
      } else {
        // archive
        const [updated] = await executor
          .update(cards)
          .set({
            archivedAt: new Date(),
            archivedBy: actorId,
            version: sql`${cards.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(cards.id, cardId))
          .returning();
        if (!updated) continue;
        finalCard = await withLabels(executor, updated);
        pending.push({
          event: {
            type: "card.archived",
            cardId,
            columnId: state.columnId,
          },
          activity: {
            boardId,
            actorId,
            entityType: "automation",
            entityId: rule.id,
            action: "automation.archived",
            metadata: { ...baseMetadata, columnId: state.columnId },
          },
        });
        effects.push({
          ruleId: rule.id,
          cardId,
          action,
          message: `Automation archived “${state.title}”. Find it in Archived items.`,
        });
        archived = true;
      }
      fired.add(rule.id);
      actionsRun += 1;
    }
  }

  return { pending, effects, card: finalCard, archived };
}
