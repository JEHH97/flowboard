import { and, eq } from "drizzle-orm";
import {
  boardActivity,
  boardAutomations,
} from "../../../platform/db/schema.js";
import {} from "../data/identity.js";
import { DEMO_TEAM } from "../data/team.js";
import { DEMO_COLUMNS, type DemoColumnKey } from "../data/board.js";
import { DEMO_CARDS } from "../data/cards.js";
import { DEMO_ACTIVITY } from "../data/activity.js";
import { DEMO_AUTOMATIONS } from "../data/automations.js";
import { type SeedContext } from "./context.js";

/**
 * Canonical activity story and automation rules, refreshed
 * in place; visitor entries/rules are never touched.
 */
export async function seedActivityAndAutomations(
  ctx: SeedContext,
  columnIds: Map<DemoColumnKey, string>,
): Promise<void> {
  const { tx, now, boardId, demoUserId, teamIds } = ctx;
  // Canonical activity: upsert the sprint story with fresh relative
  // timestamps. Only rows with canonical ids on this board are ever
  // updated, so visitor entries (different ids) always survive, and a
  // canonical id squatted on another board is left alone.
  const actorNameFor = (key: string) =>
    key === "demo"
      ? "Flowboard Demo"
      : (DEMO_TEAM.find((member) => member.key === key)?.displayName ?? null);
  for (const entry of DEMO_ACTIVITY) {
    const actorId =
      entry.actor === "demo" ? demoUserId : (teamIds.get(entry.actor) ?? null);
    const entityId =
      entry.entityType === "card"
        ? (DEMO_CARDS[entry.cardIndex ?? -1]?.id ?? boardId)
        : entry.entityType === "column"
          ? (DEMO_COLUMNS.find((column) => column.key === entry.columnKey)
              ?.id ?? boardId)
          : (actorId ?? boardId);
    const values = {
      id: entry.id,
      boardId,
      actorId,
      actorName: actorNameFor(entry.actor),
      entityType: entry.entityType,
      entityId,
      action: entry.action,
      metadata: entry.metadata,
      seq: null,
      createdAt: new Date(now.getTime() - entry.minutesAgo * 60_000),
    };
    const [inserted] = await tx
      .insert(boardActivity)
      .values(values)
      .onConflictDoNothing()
      .returning({ id: boardActivity.id });
    if (!inserted)
      await tx
        .update(boardActivity)
        .set({
          actorId: values.actorId,
          actorName: values.actorName,
          entityType: values.entityType,
          entityId: values.entityId,
          action: values.action,
          metadata: values.metadata,
          createdAt: values.createdAt,
        })
        .where(
          and(
            eq(boardActivity.id, entry.id),
            eq(boardActivity.boardId, boardId),
          ),
        );
  }

  // Canonical automations (Phase 3f): restore the sprint
  // rules; visitor rules on this board are never touched, and a
  // canonical id squatted on another board is left alone.
  for (const [index, rule] of DEMO_AUTOMATIONS.entries()) {
    const conditionColumnId = columnIds.get(rule.conditionColumn);
    const actionColumnId = columnIds.get(rule.actionColumn);
    if (!conditionColumnId || !actionColumnId) continue;
    const values = {
      boardId,
      trigger: { type: rule.trigger },
      conditions: { columnId: conditionColumnId, labelId: null },
      action: {
        type: "move" as const,
        columnId: actionColumnId,
        position: "bottom" as const,
      },
      enabled: true,
      disabledReason: null,
      position: (index + 1) * 1024,
      createdBy: demoUserId,
      updatedAt: now,
    };
    const [inserted] = await tx
      .insert(boardAutomations)
      .values({ id: rule.id, ...values })
      .onConflictDoNothing()
      .returning({ id: boardAutomations.id });
    if (!inserted)
      await tx
        .update(boardAutomations)
        .set(values)
        .where(
          and(
            eq(boardAutomations.id, rule.id),
            eq(boardAutomations.boardId, boardId),
          ),
        );
  }
}
