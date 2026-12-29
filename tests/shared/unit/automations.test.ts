import { describe, expect, it } from "vitest";
import {
  AUTOMATION_MAX_CHAIN,
  AUTOMATION_MAX_PER_BOARD,
  automationInputSchema,
  automationMatches,
  automationPatchSchema,
  automationReferences,
  describeAutomation,
  type AutomationInput,
} from "@shared/domain/automations";
import { describeActivity } from "@shared/domain/activity";
import type { ActivityEntry } from "@shared/contracts/board";

const colA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const colB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const labelId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const userId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const names = {
  columns: new Map([
    [colA, "In progress"],
    [colB, "In review"],
  ]),
  labels: new Map([[labelId, "Urgent"]]),
  members: new Map([[userId, "Maya Chen"]]),
};

const moveRule: AutomationInput = {
  trigger: { type: "checklist.completed" },
  conditions: { columnId: colA, labelId: null },
  action: { type: "move", columnId: colB, position: "bottom" },
  enabled: true,
};

describe("automation schemas (phase 3f)", () => {
  it("parses a full rule and defaults conditions/enabled", () => {
    expect(automationInputSchema.parse(moveRule)).toEqual(moveRule);
    expect(
      automationInputSchema.parse({
        trigger: { type: "card.entered_column", columnId: colB },
        action: { type: "archive" },
      }),
    ).toEqual({
      trigger: { type: "card.entered_column", columnId: colB },
      conditions: { columnId: null, labelId: null },
      action: { type: "archive" },
      enabled: true,
    });
  });

  it("rejects unknown triggers/actions and non-uuid references", () => {
    expect(
      automationInputSchema.safeParse({
        trigger: { type: "due_date.passed" },
        action: { type: "archive" },
      }).success,
    ).toBe(false);
    expect(
      automationInputSchema.safeParse({
        trigger: { type: "checklist.completed" },
        action: { type: "move", columnId: "In review" },
      }).success,
    ).toBe(false);
    expect(automationPatchSchema.safeParse({}).success).toBe(false);
    expect(automationPatchSchema.parse({ enabled: false })).toEqual({
      enabled: false,
    });
  });

  it("caps are the documented anti-abuse / anti-loop ceilings", () => {
    expect(AUTOMATION_MAX_PER_BOARD).toBe(25);
    expect(AUTOMATION_MAX_CHAIN).toBe(5);
  });
});

describe("automation evaluator", () => {
  it("matches trigger + column condition only in that column", () => {
    expect(
      automationMatches(
        moveRule,
        { type: "checklist.completed" },
        { columnId: colA, labelIds: [] },
      ),
    ).toBe(true);
    expect(
      automationMatches(
        moveRule,
        { type: "checklist.completed" },
        { columnId: colB, labelIds: [] },
      ),
    ).toBe(false);
    expect(
      automationMatches(
        moveRule,
        { type: "checklist.reopened" },
        { columnId: colA, labelIds: [] },
      ),
    ).toBe(false);
  });

  it("label condition requires the label on the card", () => {
    const rule: AutomationInput = {
      trigger: { type: "card.entered_column", columnId: colB },
      conditions: { columnId: null, labelId },
      action: { type: "assign", userId },
      enabled: true,
    };
    expect(
      automationMatches(
        rule,
        { type: "card.entered_column", columnId: colB },
        { columnId: colB, labelIds: [labelId] },
      ),
    ).toBe(true);
    expect(
      automationMatches(
        rule,
        { type: "card.entered_column", columnId: colB },
        { columnId: colB, labelIds: [] },
      ),
    ).toBe(false);
    expect(
      automationMatches(
        rule,
        { type: "card.entered_column", columnId: colA },
        { columnId: colA, labelIds: [labelId] },
      ),
    ).toBe(false);
  });

  it("collects every referenced entity exactly once", () => {
    expect(automationReferences(moveRule)).toEqual({
      columnIds: [colA, colB],
      labelIds: [],
      userIds: [],
    });
    expect(
      automationReferences({
        trigger: { type: "card.entered_column", columnId: colB },
        conditions: { columnId: colB, labelId },
        action: { type: "assign", userId },
      }),
    ).toEqual({ columnIds: [colB], labelIds: [labelId], userIds: [userId] });
  });
});

describe("describeAutomation", () => {
  it("renders the rule as one sentence for every action", () => {
    expect(describeAutomation(moveRule, names)).toBe(
      "When a checklist is completed and it is in In progress, move it to the bottom of In review.",
    );
    expect(
      describeAutomation(
        {
          trigger: { type: "card.entered_column", columnId: colB },
          conditions: { columnId: null, labelId },
          action: { type: "assign", userId },
        },
        names,
      ),
    ).toBe(
      "When a card enters In review and it has the Urgent label, assign it to Maya Chen.",
    );
    expect(
      describeAutomation(
        {
          trigger: { type: "checklist.reopened" },
          conditions: { columnId: null, labelId: null },
          action: { type: "archive" },
        },
        names,
      ),
    ).toBe("When a checklist is reopened, archive it.");
    expect(
      describeAutomation(
        {
          trigger: { type: "checklist.completed" },
          conditions: { columnId: null, labelId: null },
          action: { type: "add_label", labelId },
        },
        names,
      ),
    ).toBe("When a checklist is completed, add the Urgent label.");
  });

  it("renders the rule in Spanish", () => {
    expect(describeAutomation(moveRule, names, "es")).toBe(
      "Cuando se complete una lista de verificación y está en In progress, muévela al final de In review.",
    );
    expect(
      describeAutomation(
        moveRule,
        { columns: new Map(), labels: new Map(), members: new Map() },
        "es",
      ),
    ).toContain("una columna ausente");
  });

  it("falls back plainly when a referenced name is gone", () => {
    expect(
      describeAutomation(moveRule, {
        columns: new Map(),
        labels: new Map(),
        members: new Map(),
      }),
    ).toContain("a missing column");
  });
});

describe("automation activity descriptions", () => {
  const entry = (overrides: Partial<ActivityEntry>): ActivityEntry => ({
    id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    boardId: colA,
    actorId: userId,
    actorName: "Jesus",
    entityType: "automation",
    entityId: colB,
    action: "automation.moved",
    metadata: {
      title: "Presence",
      cardId: labelId,
      rule: "When a checklist is completed, move it.",
      detail: "from In progress to In review",
    },
    seq: 9,
    createdAt: new Date().toISOString(),
    ...overrides,
  });

  it("names the rule and who triggered it, never silent magic", () => {
    const description = describeActivity(entry({}));
    expect(description.actor).toBe("Automation");
    expect(description.lead).toBe("moved card");
    expect(description.subject).toBe("Presence");
    expect(description.detail).toContain("from In progress to In review");
    expect(description.detail).toContain("rule: When a checklist");
    expect(description.detail).toContain("triggered by Jesus");
  });

  it("describes rule CRUD and engine disable", () => {
    expect(describeActivity(entry({ action: "automation.created" })).lead).toBe(
      "created automation rule",
    );
    const disabled = describeActivity(
      entry({
        action: "automation.disabled",
        metadata: { rule: "When…", reason: "Column was archived." },
      }),
    );
    expect(disabled.actor).toBe("Automation");
    expect(disabled.detail).toBe("Column was archived.");
  });
});
