import { stableId } from "./identity.js";
import type { DemoColumnKey } from "./board.js";

/**
 * Phase 3f canonical automations: the Software sprint template rules,
 * live on Sprint 24 so completing the presence checklist in
 * In progress really moves the card to In review (and QA -> Done),
 * and reopening it there moves it back (In review -> In progress,
 * Done -> QA): each direction is its own explicit rule.
 *
 * Refresh criterion (see docs/features.md, Automations):
 * canonical rules are restored to their canonical definition and
 * switched back on at every seed run, exactly like canonical
 * checklist items; visitor-created rules are never touched, and a
 * canonical rule a visitor deleted is recreated. Canonical active
 * cards likewise return to their canonical column/order and leave
 * the trash on reseed, so the demo always restarts pristine even
 * after an automation moved a card; visitor cards, comments, rules
 * and edits to canonical titles are preserved.
 */
export const DEMO_AUTOMATIONS = [
  {
    id: stableId(1401),
    trigger: "checklist.completed" as const,
    conditionColumn: "in-progress" as DemoColumnKey,
    actionColumn: "in-review" as DemoColumnKey,
  },
  {
    id: stableId(1402),
    trigger: "checklist.completed" as const,
    conditionColumn: "qa" as DemoColumnKey,
    actionColumn: "done" as DemoColumnKey,
  },
  // The way back is its own explicit rule: unticking an item in
  // In review (or Done) returns the card to the previous gate.
  {
    id: stableId(1403),
    trigger: "checklist.reopened" as const,
    conditionColumn: "in-review" as DemoColumnKey,
    actionColumn: "in-progress" as DemoColumnKey,
  },
  {
    id: stableId(1404),
    trigger: "checklist.reopened" as const,
    conditionColumn: "done" as DemoColumnKey,
    actionColumn: "qa" as DemoColumnKey,
  },
] as const;
