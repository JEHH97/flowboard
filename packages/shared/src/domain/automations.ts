import { z } from "zod";

/**
 * Phase 3f board automations: user-defined "when X, do Y" rules.
 *
 * One rule is deliberately small in v1 — one trigger, optional
 * conditions, one action — so every rule reads as one sentence and
 * its behaviour is predictable. The shape is a discriminated union
 * per slot, so v2 (more triggers/actions, card dependencies) extends
 * the unions instead of reshaping stored rules.
 *
 * Triggers are transitions, not states: "checklist completed" fires
 * when a card's checklist crosses from incomplete to complete (the
 * last open item ticked, or the last open item removed), never on
 * every later edit of an already-complete list. "Card entered a
 * column" fires when a card arrives in that column by drag, by
 * creation, or by another automation — which is what makes chains
 * possible, and why the engine caps them (see AUTOMATION_MAX_CHAIN).
 */

/** Anti-abuse ceiling: rules per board. */
export const AUTOMATION_MAX_PER_BOARD = 25;
/**
 * Anti-loop ceiling: at most this many automation actions run for one
 * originating mutation, and each rule fires at most once within it.
 * Two rules moving a card back and forth therefore stop after the
 * second move instead of ping-ponging forever.
 */
export const AUTOMATION_MAX_CHAIN = 5;

const uuid = z.string().uuid();

export const automationTriggerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("checklist.completed") }),
  z.object({ type: z.literal("checklist.reopened") }),
  z.object({ type: z.literal("card.entered_column"), columnId: uuid }),
  z.object({ type: z.literal("card.due_soon") }),
  z.object({ type: z.literal("card.due_overdue") }),
]);
export type AutomationTrigger = z.infer<typeof automationTriggerSchema>;

/** Optional guards, both must hold when present. */
export const automationConditionsSchema = z.object({
  columnId: uuid.nullable().default(null),
  labelId: uuid.nullable().default(null),
});
export type AutomationConditions = z.infer<typeof automationConditionsSchema>;

export const automationActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("move"),
    columnId: uuid,
    position: z.enum(["top", "bottom"]).default("bottom"),
  }),
  z.object({ type: z.literal("assign"), userId: uuid }),
  z.object({ type: z.literal("add_label"), labelId: uuid }),
  z.object({ type: z.literal("archive") }),
]);
export type AutomationAction = z.infer<typeof automationActionSchema>;

export const automationInputSchema = z.object({
  trigger: automationTriggerSchema,
  conditions: automationConditionsSchema.default({
    columnId: null,
    labelId: null,
  }),
  action: automationActionSchema,
  enabled: z.boolean().default(true),
});
export type AutomationInput = z.infer<typeof automationInputSchema>;

/** Partial edit; the merged rule is revalidated as a whole. */
export const automationPatchSchema = z
  .object({
    trigger: automationTriggerSchema.optional(),
    conditions: automationConditionsSchema.optional(),
    action: automationActionSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "Nothing to update",
  });
export type AutomationPatch = z.infer<typeof automationPatchSchema>;

export const automationRecordSchema = z.object({
  id: uuid,
  boardId: uuid,
  trigger: automationTriggerSchema,
  conditions: automationConditionsSchema,
  action: automationActionSchema,
  enabled: z.boolean(),
  /** Why the engine switched the rule off (broken reference), if it did. */
  disabledReason: z.string().max(300).nullable(),
  /** Evaluation order within the board (creation order in v1). */
  position: z.number(),
  createdBy: uuid.nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type AutomationRecord = z.infer<typeof automationRecordSchema>;

/** One automation effect, returned to whoever triggered it for the toast. */
export const automationEffectSchema = z.object({
  ruleId: uuid,
  cardId: uuid,
  action: automationActionSchema,
  message: z.string().max(400),
});
export type AutomationEffect = z.infer<typeof automationEffectSchema>;

/** Every board entity a rule points at, for validation and indicators. */
export interface AutomationReferences {
  columnIds: string[];
  labelIds: string[];
  userIds: string[];
}

export function automationReferences(rule: {
  trigger: AutomationTrigger;
  conditions: AutomationConditions;
  action: AutomationAction;
}): AutomationReferences {
  const columnIds = new Set<string>();
  const labelIds = new Set<string>();
  const userIds = new Set<string>();
  if (rule.trigger.type === "card.entered_column")
    columnIds.add(rule.trigger.columnId);
  if (rule.conditions.columnId) columnIds.add(rule.conditions.columnId);
  if (rule.conditions.labelId) labelIds.add(rule.conditions.labelId);
  if (rule.action.type === "move") columnIds.add(rule.action.columnId);
  if (rule.action.type === "assign") userIds.add(rule.action.userId);
  if (rule.action.type === "add_label") labelIds.add(rule.action.labelId);
  return {
    columnIds: [...columnIds],
    labelIds: [...labelIds],
    userIds: [...userIds],
  };
}

/** What just happened to a card, as the engine sees it. */
export type AutomationEvent =
  | { type: "checklist.completed" }
  | { type: "checklist.reopened" }
  | { type: "card.entered_column"; columnId: string }
  | { type: "card.due_soon" }
  | { type: "card.due_overdue" };

/** The card state conditions are checked against. */
export interface AutomationCardState {
  columnId: string;
  labelIds: readonly string[];
}

/**
 * Pure evaluator: does this rule fire for this event on a card in
 * this state? The engine calls it with the card's freshest state at
 * each step of a chain, so conditions always see earlier actions.
 */
export function automationMatches(
  rule: {
    trigger: AutomationTrigger;
    conditions: AutomationConditions;
  },
  event: AutomationEvent,
  card: AutomationCardState,
): boolean {
  if (rule.trigger.type !== event.type) return false;
  if (
    rule.trigger.type === "card.entered_column" &&
    event.type === "card.entered_column" &&
    rule.trigger.columnId !== event.columnId
  )
    return false;
  if (rule.conditions.columnId && rule.conditions.columnId !== card.columnId)
    return false;
  if (
    rule.conditions.labelId &&
    !card.labelIds.includes(rule.conditions.labelId)
  )
    return false;
  return true;
}

/** Display names for the entities a rule references. */
export interface AutomationNames {
  columns: ReadonlyMap<string, string> | Record<string, string>;
  labels: ReadonlyMap<string, string> | Record<string, string>;
  members: ReadonlyMap<string, string> | Record<string, string>;
}

function lookup(
  source: ReadonlyMap<string, string> | Record<string, string>,
  id: string,
  fallback: string,
): string {
  const value =
    source instanceof Map
      ? source.get(id)
      : (source as Record<string, string>)[id];
  return value ?? fallback;
}

/**
 * The rule as one natural-language sentence — the panel, the activity
 * snapshot and the builder preview all render this exact text, so a
 * rule never reads differently in two places. Missing names (a
 * deleted column) fall back to a plain placeholder; the engine
 * disables such rules and the panel shows the reason next to it.
 */
export function describeAutomation(
  rule: {
    trigger: AutomationTrigger;
    conditions: AutomationConditions;
    action: AutomationAction;
  },
  names: AutomationNames,
  locale: "en" | "es" = "en",
): string {
  const es = locale === "es";
  const L = (en: string, spanish: string) => (es ? spanish : en);
  const column = (id: string) =>
    lookup(names.columns, id, L("a missing column", "una columna ausente"));
  const label = (id: string) =>
    lookup(names.labels, id, L("a missing label", "una etiqueta ausente"));
  const member = (id: string) =>
    lookup(names.members, id, L("a former member", "un exmiembro"));

  let when: string;
  switch (rule.trigger.type) {
    case "checklist.completed":
      when = L(
        "When a checklist is completed",
        "Cuando se complete una lista de verificación",
      );
      break;
    case "checklist.reopened":
      when = L(
        "When a checklist is reopened",
        "Cuando se reabra una lista de verificación",
      );
      break;
    case "card.entered_column":
      when = L(
        `When a card enters ${column(rule.trigger.columnId)}`,
        `Cuando una tarjeta entre en ${column(rule.trigger.columnId)}`,
      );
      break;
    case "card.due_soon":
      when = L(
        "When a card is due within 24 hours",
        "Cuando una tarjeta venza en 24 horas",
      );
      break;
    case "card.due_overdue":
      when = L("When a card becomes overdue", "Cuando una tarjeta venza");
      break;
  }
  const guards: string[] = [];
  if (rule.conditions.columnId)
    guards.push(
      L(
        `it is in ${column(rule.conditions.columnId)}`,
        `está en ${column(rule.conditions.columnId)}`,
      ),
    );
  if (rule.conditions.labelId)
    guards.push(
      L(
        `it has the ${label(rule.conditions.labelId)} label`,
        `tiene la etiqueta ${label(rule.conditions.labelId)}`,
      ),
    );
  const condition = guards.length
    ? ` ${L("and", "y")} ${guards.join(` ${L("and", "y")} `)}`
    : "";

  let then: string;
  switch (rule.action.type) {
    case "move":
      then = L(
        `move it to the ${rule.action.position} of ${column(rule.action.columnId)}`,
        `muévela al ${rule.action.position === "top" ? "inicio" : "final"} de ${column(rule.action.columnId)}`,
      );
      break;
    case "assign":
      then = L(
        `assign it to ${member(rule.action.userId)}`,
        `asígnala a ${member(rule.action.userId)}`,
      );
      break;
    case "add_label":
      then = L(
        `add the ${label(rule.action.labelId)} label`,
        `añade la etiqueta ${label(rule.action.labelId)}`,
      );
      break;
    case "archive":
      then = L("archive it", "archívala");
      break;
  }
  return `${when}${condition}, ${then}.`;
}

/**
 * Template-carried rules (Phase 3e seam, filled in 3f) reference
 * columns and labels by name, because a template definition exists
 * before any board does. Seeding resolves names to the new board's
 * ids; assign actions are excluded — a template cannot know people.
 */
export const templateAutomationSchema = z.object({
  trigger: z.discriminatedUnion("type", [
    z.object({ type: z.literal("checklist.completed") }),
    z.object({ type: z.literal("checklist.reopened") }),
    z.object({
      type: z.literal("card.entered_column"),
      column: z.string().trim().min(1).max(80),
    }),
    z.object({ type: z.literal("card.due_soon") }),
    z.object({ type: z.literal("card.due_overdue") }),
  ]),
  conditions: z
    .object({
      column: z.string().trim().min(1).max(80).nullable().default(null),
      label: z.string().trim().min(1).max(32).nullable().default(null),
    })
    .default({ column: null, label: null }),
  action: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("move"),
      column: z.string().trim().min(1).max(80),
      position: z.enum(["top", "bottom"]).default("bottom"),
    }),
    z.object({
      type: z.literal("add_label"),
      label: z.string().trim().min(1).max(32),
    }),
    z.object({ type: z.literal("archive") }),
  ]),
  enabled: z.boolean().default(true),
});
export type TemplateAutomation = z.infer<typeof templateAutomationSchema>;
