import { describe, expect, it } from "vitest";
import { describeActivity } from "@shared/domain/activity";
import {
  BOARD_TEMPLATES,
  TEMPLATE_MAX_COLUMNS,
  TEMPLATE_MAX_LABELS,
  TEMPLATE_MAX_SAMPLE_CARDS,
  boardTemplateSchema,
  getBoardTemplate,
} from "@shared/domain/templates";
import {
  activityActionSchema,
  createBoardSchema,
  updateBoardSchema,
  type ActivityEntry,
} from "@shared/contracts/board";

describe("board template definitions (phase 3e)", () => {
  it("ships the thirteen approved templates in gallery order", () => {
    expect(BOARD_TEMPLATES.map((template) => template.id)).toEqual([
      "software-sprint",
      "simple-kanban",
      "bug-triage",
      "product-launch",
      "personal",
      "content-calendar",
      "hiring-pipeline",
      "employee-onboarding",
      "support-tickets",
      "sales-pipeline",
      "event-planning",
      "retrospective",
      "roadmap-now-next-later",
    ]);
    expect(BOARD_TEMPLATES.map((template) => template.name)).toEqual([
      "Software sprint",
      "Simple Kanban",
      "Bug triage",
      "Product launch",
      "Personal",
      "Content calendar",
      "Hiring pipeline",
      "Employee onboarding",
      "Support tickets",
      "Simple sales pipeline",
      "Event planning",
      "Retrospective",
      "Roadmap Now / Next / Later",
    ]);
  });

  it("every definition validates and is versioned", () => {
    for (const template of BOARD_TEMPLATES) {
      expect(boardTemplateSchema.parse(template)).toEqual(template);
      expect(template.version).toBeGreaterThanOrEqual(1);
      expect(template.columns.length).toBeLessThanOrEqual(TEMPLATE_MAX_COLUMNS);
      expect(template.labels.length).toBeLessThanOrEqual(TEMPLATE_MAX_LABELS);
      expect(template.sampleCards.length).toBeLessThanOrEqual(
        TEMPLATE_MAX_SAMPLE_CARDS,
      );
      expect(template.sampleCards.length).toBeGreaterThan(0);
      expect(template.suggestedBoardName.length).toBeLessThanOrEqual(100);
    }
  });

  it("columns and labels are unique and samples only reference real ones", () => {
    for (const template of BOARD_TEMPLATES) {
      expect(new Set(template.columns).size).toBe(template.columns.length);
      const labelNames = template.labels.map((label) => label.name);
      expect(new Set(labelNames).size).toBe(labelNames.length);
      for (const card of template.sampleCards) {
        expect(
          template.columns.map((c) => (typeof c === "string" ? c : c.name)),
        ).toContain(card.column);
        for (const label of card.labels) expect(labelNames).toContain(label);
      }
    }
  });

  it("simple kanban is the three-column starter used at registration", () => {
    const template = getBoardTemplate("simple-kanban");
    expect(template?.columns).toEqual(["To do", "Doing", "Done"]);
  });

  it("unknown ids resolve to null, never a fallback template", () => {
    expect(getBoardTemplate("nope")).toBeNull();
    expect(getBoardTemplate("")).toBeNull();
    expect(getBoardTemplate("SOFTWARE-SPRINT")).toBeNull();
  });

  it("rejects malformed definitions", () => {
    const [first] = BOARD_TEMPLATES;
    if (!first) throw new Error("templates missing");
    const duplicateColumns = {
      ...first,
      columns: [...first.columns, first.columns[0]],
    };
    expect(boardTemplateSchema.safeParse(duplicateColumns).success).toBe(false);
    const straySample = {
      ...first,
      sampleCards: [
        { column: "Nowhere", title: "Lost", labels: [] as string[] },
      ],
    };
    expect(boardTemplateSchema.safeParse(straySample).success).toBe(false);
    const strayLabel = {
      ...first,
      sampleCards: [
        {
          column: first.columns[0],
          title: "Lost",
          labels: ["Not a label"],
        },
      ],
    };
    expect(boardTemplateSchema.safeParse(strayLabel).success).toBe(false);
    // Malformed automations and stray references are rejected (3f).
    const withAutomation = { ...first, automations: [{ rule: "x" }] };
    expect(boardTemplateSchema.safeParse(withAutomation).success).toBe(false);
    const strayAutomation = {
      ...first,
      automations: [
        {
          trigger: { type: "checklist.completed" },
          conditions: { column: "Nowhere", label: null },
          action: { type: "archive" },
        },
      ],
    };
    expect(boardTemplateSchema.safeParse(strayAutomation).success).toBe(false);
  });
});

describe("create board schema (phase 3e)", () => {
  it("blank creation is unchanged and template fields are optional", () => {
    expect(createBoardSchema.parse({ name: "  Board  " })).toEqual({
      name: "Board",
    });
    expect(
      createBoardSchema.parse({
        name: "Board",
        templateId: "bug-triage",
        includeSampleCards: false,
      }),
    ).toEqual({
      name: "Board",
      templateId: "bug-triage",
      includeSampleCards: false,
    });
  });

  it("rejects oversized template ids and non-boolean sample flags", () => {
    expect(
      createBoardSchema.safeParse({ name: "B", templateId: "x".repeat(65) })
        .success,
    ).toBe(false);
    expect(
      createBoardSchema.safeParse({ name: "B", includeSampleCards: "yes" })
        .success,
    ).toBe(false);
  });

  it("renaming cannot carry a template", () => {
    expect(updateBoardSchema.safeParse({ name: "Renamed" }).success).toBe(true);
    expect(
      updateBoardSchema.safeParse({ templateId: "personal" }).success,
    ).toBe(false);
  });
});

describe("board.created activity (phase 3e)", () => {
  const entry = (metadata: ActivityEntry["metadata"]): ActivityEntry => ({
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    boardId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    actorId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    actorName: "Maya Chen",
    entityType: "board",
    entityId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    action: "board.created",
    metadata,
    seq: 1,
    createdAt: "2026-12-25T12:00:00.000Z",
  });

  it("is a known activity action", () => {
    expect(activityActionSchema.parse("board.created")).toBe("board.created");
  });

  it("renders template provenance when present", () => {
    expect(
      describeActivity(
        entry({ name: "Sprint board", templateName: "Software sprint" }),
      ),
    ).toEqual({
      actor: "Maya Chen",
      lead: "created the board",
      subject: "Sprint board",
      detail: "from the Software sprint template",
    });
    expect(describeActivity(entry({ name: "Scratch" })).detail).toBeNull();
  });
});

describe("template automations (phase 3f)", () => {
  it("software sprint carries the checklist round-trip pairs", () => {
    const template = getBoardTemplate("software-sprint");
    expect(template?.version).toBe(3);
    expect(template?.automations).toEqual([
      {
        trigger: { type: "checklist.completed" },
        conditions: { column: "In progress", label: null },
        action: { type: "move", column: "In review", position: "bottom" },
        enabled: true,
      },
      {
        trigger: { type: "checklist.completed" },
        conditions: { column: "QA", label: null },
        action: { type: "move", column: "Done", position: "bottom" },
        enabled: true,
      },
      {
        trigger: { type: "checklist.reopened" },
        conditions: { column: "In review", label: null },
        action: { type: "move", column: "In progress", position: "bottom" },
        enabled: true,
      },
      {
        trigger: { type: "checklist.reopened" },
        conditions: { column: "Done", label: null },
        action: { type: "move", column: "QA", position: "bottom" },
        enabled: true,
      },
    ]);
  });

  it("simple kanban and bug triage carry a round-trip pair each", () => {
    expect(getBoardTemplate("simple-kanban")?.automations).toHaveLength(2);
    expect(getBoardTemplate("bug-triage")?.automations).toHaveLength(2);
    expect(getBoardTemplate("product-launch")?.automations).toEqual([]);
    expect(getBoardTemplate("personal")?.automations).toEqual([]);
  });
});
