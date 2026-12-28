import { z } from "zod";
import {
  templateAutomationSchema,
  type TemplateAutomation,
} from "./automations.js";

/**
 * Phase 3e board templates: predefined, versioned definitions in code.
 *
 * A template is pure data — columns, labels and optional sample cards —
 * so creating a board from one needs no schema of its own: the API seeds
 * the ordinary rows in the same transaction that creates the board.
 * Definitions are versioned (`version`) so a future edit to a template
 * never silently rewrites boards created from an earlier shape; the
 * version that seeded a board is recorded in its board.created activity
 * metadata. Saving your own board as a template is out of scope for v1.
 *
 * `automations` (the Phase 3e seam, filled in 3f) carries rule
 * definitions referencing columns/labels by name; seeding resolves
 * them to the new board's ids and creates ordinary, editable rules.
 * Templates that gained rules bumped their `version`, so boards
 * created earlier keep the shape they were seeded with.
 */

/** Anti-abuse ceilings: a template can never seed an unbounded board. */
export const TEMPLATE_MAX_COLUMNS = 24;
export const TEMPLATE_MAX_LABELS = 32;
export const TEMPLATE_MAX_SAMPLE_CARDS = 200;
export const TEMPLATE_MAX_AUTOMATIONS = 25;

export const boardTemplateIdSchema = z.enum([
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
export type BoardTemplateId = z.infer<typeof boardTemplateIdSchema>;

const templateLabelSchema = z.object({
  name: z.string().trim().min(1).max(32),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
});

const templateSampleCardSchema = z.object({
  /** Column name, exactly as listed in `columns`. */
  column: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(180),
  description: z.string().max(4000).optional(),
  /** Label names, each exactly as listed in `labels`. */
  labels: z.array(z.string().trim().min(1).max(32)).max(12).default([]),
  priority: z.enum(["none", "low", "medium", "high", "urgent"]).optional(),
  startOffsetDays: z.number().int().min(-365).max(3650).nullable().optional(),
  dueOffsetDays: z.number().int().min(-365).max(3650).nullable().optional(),
  checklist: z.array(z.string().trim().min(1).max(200)).max(100).default([]),
  checklists: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(100),
        items: z.array(z.string().trim().min(1).max(200)).max(100).default([]),
      }),
    )
    .max(10)
    .default([]),
  customValues: z
    .record(
      z.string().min(1).max(60),
      z.union([z.string().max(500), z.number()]),
    )
    .default({}),
  blockedByTitles: z
    .array(z.string().trim().min(1).max(180))
    .max(50)
    .default([]),
});

const boardTemplateObjectSchema = z.object({
  id: boardTemplateIdSchema,
  version: z.number().int().min(1),
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().min(1).max(160),
  suggestedBoardName: z.string().trim().min(1).max(100),
  /** Accent for the gallery preview; board content keeps label colours. */
  accent: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  columns: z
    .array(
      z.union([
        z.string().trim().min(1).max(80),
        z.object({
          name: z.string().trim().min(1).max(80),
          wipLimit: z.number().int().min(1).max(10000).nullable().optional(),
        }),
      ]),
    )
    .min(1)
    .max(TEMPLATE_MAX_COLUMNS),
  labels: z.array(templateLabelSchema).max(TEMPLATE_MAX_LABELS),
  customFields: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(60),
        type: z.enum(["text", "number", "select", "date"]),
        options: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
      }),
    )
    .max(20)
    .default([]),
  sampleCards: z.array(templateSampleCardSchema).max(TEMPLATE_MAX_SAMPLE_CARDS),
  automations: z.array(templateAutomationSchema).max(TEMPLATE_MAX_AUTOMATIONS),
});
const refineBoardTemplate = (
  template: Pick<
    z.infer<typeof boardTemplateObjectSchema>,
    "columns" | "labels" | "sampleCards" | "automations"
  >,
  ctx: z.RefinementCtx,
) => {
  const unique = (values: string[]) =>
    new Set(values.map((value) => value.toLowerCase())).size === values.length;
  const columnNames = template.columns.map((c) =>
    typeof c === "string" ? c : c.name,
  );
  if (!unique(columnNames))
    ctx.addIssue({
      code: "custom",
      path: ["columns"],
      message: "Template columns must be unique",
    });
  if (!unique(template.labels.map((label) => label.name)))
    ctx.addIssue({
      code: "custom",
      path: ["labels"],
      message: "Template labels must be unique",
    });
  template.sampleCards.forEach((card, index) => {
    if (!columnNames.includes(card.column))
      ctx.addIssue({
        code: "custom",
        path: ["sampleCards", index, "column"],
        message: "Sample card column must be one of the template columns",
      });
    for (const label of card.labels)
      if (!template.labels.some((entry) => entry.name === label))
        ctx.addIssue({
          code: "custom",
          path: ["sampleCards", index, "labels"],
          message: "Sample card labels must be template labels",
        });
  });
  template.automations.forEach((rule, index) => {
    const columnRefs = [
      rule.trigger.type === "card.entered_column" ? rule.trigger.column : null,
      rule.conditions.column,
      rule.action.type === "move" ? rule.action.column : null,
    ].filter((name): name is string => name !== null);
    for (const name of columnRefs)
      if (!columnNames.includes(name))
        ctx.addIssue({
          code: "custom",
          path: ["automations", index],
          message: "Automation columns must be template columns",
        });
    const labelRefs = [
      rule.conditions.label,
      rule.action.type === "add_label" ? rule.action.label : null,
    ].filter((name): name is string => name !== null);
    for (const name of labelRefs)
      if (!template.labels.some((entry) => entry.name === name))
        ctx.addIssue({
          code: "custom",
          path: ["automations", index],
          message: "Automation labels must be template labels",
        });
  });
};
export const boardTemplateSchema =
  boardTemplateObjectSchema.superRefine(refineBoardTemplate);
export type BoardTemplate = z.infer<typeof boardTemplateSchema>;
export type BoardTemplateLabel = z.infer<typeof templateLabelSchema>;
export type BoardTemplateSampleCard = z.infer<typeof templateSampleCardSchema>;
export type { TemplateAutomation };

const define = (template: z.input<typeof boardTemplateSchema>): BoardTemplate =>
  boardTemplateSchema.parse(template);

export const BOARD_TEMPLATES: BoardTemplate[] = [
  define({
    id: "software-sprint",
    version: 3,
    name: "Software sprint",
    description:
      "A two-week delivery flow with review and QA gates before Done.",
    suggestedBoardName: "Sprint board",
    accent: "#176c52",
    columns: ["Backlog", "Ready", "In progress", "In review", "QA", "Done"],
    labels: [
      { name: "Feature", color: "#3da35d" },
      { name: "Bug", color: "#d64545" },
      { name: "Design", color: "#8b5cf6" },
      { name: "Backend", color: "#3b82c4" },
      { name: "Frontend", color: "#0f9b8e" },
      { name: "Urgent", color: "#ea580c" },
    ],
    sampleCards: [
      {
        column: "Backlog",
        title: "Plan the next sprint goal",
        description:
          "Agree the one outcome this sprint exists for, then pull only the work that serves it into Ready.",
        labels: ["Feature"],
      },
      {
        column: "Ready",
        title: "Write acceptance criteria for the top story",
        description:
          "A story is Ready when anyone on the team could pick it up: scope, edge cases and how it will be verified.",
        labels: ["Feature"],
      },
      {
        column: "In progress",
        title: "Build the first slice end to end",
        description:
          "Ship the thinnest working path through UI, API and data before widening the feature.",
        labels: ["Frontend", "Backend"],
      },
      {
        column: "In review",
        title: "Review the open pull request",
        description:
          "Small diffs, clear intent, tests that prove the change. Approve or request changes — never leave it waiting.",
        labels: ["Backend"],
      },
      {
        column: "QA",
        title: "Verify the fix on staging",
        description:
          "Reproduce the original bug first, then confirm it is gone and nothing around it regressed.",
        labels: ["Bug"],
      },
      {
        column: "Done",
        title: "Demo what shipped this week",
        description:
          "Close the loop: show the working result, note what was learned, archive the card when the sprint ends.",
        labels: ["Design"],
      },
    ],
    automations: [
      {
        trigger: { type: "checklist.completed" },
        conditions: { column: "In progress", label: null },
        action: { type: "move", column: "In review", position: "bottom" },
      },
      {
        trigger: { type: "checklist.completed" },
        conditions: { column: "QA", label: null },
        action: { type: "move", column: "Done", position: "bottom" },
      },
      // The way back is its own explicit rule: reopening the
      // checklist returns the card to the gate it came from.
      {
        trigger: { type: "checklist.reopened" },
        conditions: { column: "In review", label: null },
        action: { type: "move", column: "In progress", position: "bottom" },
      },
      {
        trigger: { type: "checklist.reopened" },
        conditions: { column: "Done", label: null },
        action: { type: "move", column: "QA", position: "bottom" },
      },
    ],
  }),
  define({
    id: "simple-kanban",
    version: 3,
    name: "Simple Kanban",
    description: "Three calm columns for any kind of work. Start here.",
    suggestedBoardName: "Kanban board",
    accent: "#0f9b8e",
    columns: ["To do", "Doing", "Done"],
    labels: [
      { name: "Priority", color: "#ea580c" },
      { name: "Idea", color: "#8b5cf6" },
      { name: "Blocked", color: "#d64545" },
    ],
    sampleCards: [
      {
        column: "To do",
        title: "Add your first card",
        description:
          "Use the composer at the bottom of a column. A card is one piece of work with a clear finish line.",
        labels: ["Idea"],
      },
      {
        column: "To do",
        title: "Drag a card to Doing when you start it",
        description:
          "Keep Doing short — finishing beats starting. Everyone on the board sees the move live.",
        labels: [],
      },
      {
        column: "Doing",
        title: "Open a card to add detail",
        description:
          "Descriptions, labels, assignees, due dates, checklists and comments all live inside the card.",
        labels: ["Priority"],
      },
      {
        column: "Done",
        title: "Archive finished work",
        description:
          "Done cards can be archived from the card menu and restored from Archived items whenever you need them.",
        labels: [],
      },
    ],
    automations: [
      {
        trigger: { type: "checklist.completed" },
        conditions: { column: "Doing", label: null },
        action: { type: "move", column: "Done", position: "bottom" },
      },
      {
        trigger: { type: "checklist.reopened" },
        conditions: { column: "Done", label: null },
        action: { type: "move", column: "Doing", position: "bottom" },
      },
    ],
  }),
  define({
    id: "bug-triage",
    version: 3,
    name: "Bug triage",
    description:
      "From first report to verified fix, with severity labels up front.",
    suggestedBoardName: "Bug triage",
    accent: "#d64545",
    columns: ["New", "Triaging", "Confirmed", "Fixing", "Verifying", "Closed"],
    labels: [
      { name: "Critical", color: "#b3261e" },
      { name: "Regression", color: "#ea580c" },
      { name: "Customer report", color: "#3b82c4" },
      { name: "Needs info", color: "#d97706" },
    ],
    sampleCards: [
      {
        column: "New",
        title: "Example: checkout button unresponsive on Safari",
        description:
          "Reports land here first. Capture who hit it, where, and how often before moving the card on.",
        labels: ["Customer report"],
      },
      {
        column: "Triaging",
        title: "Reproduce before you prioritise",
        description:
          "Steps, expected vs actual, browser and version. If it cannot be reproduced, ask for info and label it.",
        labels: ["Needs info"],
      },
      {
        column: "Confirmed",
        title: "Severity and owner agreed",
        description:
          "A confirmed bug has a severity label and one owner. Critical jumps the queue; the rest wait their turn.",
        labels: ["Critical"],
      },
      {
        column: "Fixing",
        title: "Fix with a regression test",
        description:
          "The test that fails before the fix and passes after it is what keeps this bug closed.",
        labels: ["Regression"],
      },
      {
        column: "Verifying",
        title: "Verify on the build customers use",
        description:
          "Confirm the fix in production-like conditions, then close the card and tell the reporter.",
        labels: [],
      },
    ],
    automations: [
      {
        trigger: { type: "checklist.completed" },
        conditions: { column: "Fixing", label: null },
        action: { type: "move", column: "Verifying", position: "bottom" },
      },
      {
        trigger: { type: "checklist.reopened" },
        conditions: { column: "Verifying", label: null },
        action: { type: "move", column: "Fixing", position: "bottom" },
      },
    ],
  }),
  define({
    id: "product-launch",
    version: 1,
    name: "Product launch",
    description:
      "Ideas to announcement: marketing, design and engineering in one flow.",
    suggestedBoardName: "Product launch",
    accent: "#8b5cf6",
    columns: [
      "Ideas",
      "Planning",
      "In production",
      "Ready to launch",
      "Launched",
    ],
    labels: [
      { name: "Marketing", color: "#c0265c" },
      { name: "Design", color: "#8b5cf6" },
      { name: "Engineering", color: "#3b82c4" },
      { name: "Legal", color: "#64748b" },
      { name: "Announcement", color: "#d97706" },
    ],
    sampleCards: [
      {
        column: "Ideas",
        title: "Name the launch story in one sentence",
        description:
          "If the story does not fit in a sentence, the launch is not ready to plan yet.",
        labels: ["Marketing"],
      },
      {
        column: "Planning",
        title: "Lock scope, date and owners",
        description:
          "Every launch asset gets one owner and one date. Legal review is scheduled now, not discovered later.",
        labels: ["Legal"],
      },
      {
        column: "In production",
        title: "Build the landing page and assets",
        description:
          "Copy, visuals and the product itself move together so launch day is assembly, not creation.",
        labels: ["Design", "Engineering"],
      },
      {
        column: "Ready to launch",
        title: "Dry-run the announcement",
        description:
          "Links, pricing, support macros and the rollback plan, checked once end to end before anyone posts.",
        labels: ["Announcement"],
      },
      {
        column: "Launched",
        title: "Watch the first day closely",
        description:
          "Monitor signups, errors and support. Thank early users, fix fast, and write down what you learned.",
        labels: ["Marketing"],
      },
    ],
    automations: [],
  }),
  define({
    id: "personal",
    version: 1,
    name: "Personal",
    description: "Inbox, today and this week — a gentle system for life admin.",
    suggestedBoardName: "Personal",
    accent: "#d97706",
    columns: ["Inbox", "Today", "This week", "Waiting", "Done"],
    labels: [
      { name: "Home", color: "#3da35d" },
      { name: "Health", color: "#0f9b8e" },
      { name: "Finance", color: "#3b82c4" },
      { name: "Errands", color: "#d97706" },
    ],
    sampleCards: [
      {
        column: "Inbox",
        title: "Capture everything here first",
        description:
          "Errands, ideas, bills, appointments — get them out of your head, sort them once a day.",
        labels: [],
      },
      {
        column: "Today",
        title: "Pick at most three things for today",
        description:
          "A short Today column you actually finish beats a long one you carry over.",
        labels: ["Home"],
      },
      {
        column: "This week",
        title: "Book the appointment you keep postponing",
        description: "Two minutes of booking now saves a week of remembering.",
        labels: ["Health"],
      },
      {
        column: "Waiting",
        title: "Waiting on a reply? Park it here",
        description:
          "Cards in Waiting are someone else's move. Check in weekly, not hourly.",
        labels: ["Finance"],
      },
    ],
    automations: [],
  }),
];

const flow = (
  id: BoardTemplateId,
  name: string,
  description: string,
  accent: string,
  columns: string[],
  labels: Array<[string, string]>,
  cards: Array<[string, string, string]>,
): BoardTemplate =>
  define({
    id,
    version: 1,
    name,
    description,
    suggestedBoardName: name,
    accent,
    columns: columns.map((column, index) =>
      index === 1 ? { name: column, wipLimit: 5 } : column,
    ),
    labels: labels.map(([label, color]) => ({ name: label, color })),
    sampleCards: cards.map(([column, title, label], index) => ({
      column,
      title,
      description: `**${title}**\n\n- Clarify the outcome\n- Do the work\n- Verify and share the result`,
      labels: label ? [label] : [],
      priority: index === 0 ? "high" : "medium",
      startOffsetDays: index,
      dueOffsetDays: index + 3,
      checklist: index === 1 ? ["Prepare", "Review", "Complete"] : [],
    })),
    automations:
      columns.length > 2
        ? [
            {
              trigger: { type: "checklist.completed" },
              conditions: { column: columns[1] as string, label: null },
              action: {
                type: "move",
                column: columns[2] as string,
                position: "bottom",
              },
            },
            {
              trigger: { type: "checklist.reopened" },
              conditions: { column: columns[2] as string, label: null },
              action: {
                type: "move",
                column: columns[1] as string,
                position: "bottom",
              },
            },
          ]
        : [],
  });

BOARD_TEMPLATES.push(
  flow(
    "content-calendar",
    "Content calendar",
    "Plan, draft, review and publish content on a steady cadence.",
    "#c0265c",
    ["Ideas", "Drafting", "Review", "Scheduled", "Published"],
    [
      ["Blog", "#3b82c4"],
      ["Social", "#c0265c"],
      ["Video", "#8b5cf6"],
    ],
    [
      ["Ideas", "Collect next month's topics", "Blog"],
      ["Drafting", "Draft the launch story", "Blog"],
      ["Review", "Review visuals and links", "Social"],
      ["Scheduled", "Schedule the announcement", "Social"],
    ],
  ),
  flow(
    "hiring-pipeline",
    "Hiring pipeline",
    "Move candidates from application to signed offer without losing context.",
    "#176c52",
    ["Applied", "Screening", "Interview", "Offer", "Hired"],
    [
      ["Engineering", "#3b82c4"],
      ["Design", "#8b5cf6"],
      ["Urgent", "#ea580c"],
    ],
    [
      ["Applied", "Review new applications", "Engineering"],
      ["Screening", "Screen the shortlist", "Design"],
      ["Interview", "Prepare interview panel", "Engineering"],
      ["Offer", "Send the offer", "Urgent"],
    ],
  ),
  flow(
    "employee-onboarding",
    "Employee onboarding",
    "A calm first month: accounts, buddy, first task and check-ins.",
    "#0f9b8e",
    ["Before day one", "First week", "First month", "Done"],
    [
      ["IT", "#3b82c4"],
      ["People", "#c0265c"],
      ["Learning", "#d97706"],
    ],
    [
      ["Before day one", "Prepare accounts and equipment", "IT"],
      ["First week", "Meet the team and buddy", "People"],
      ["First month", "Ship a first small task", "Learning"],
      ["Done", "Thirty-day check-in", "People"],
    ],
  ),
  flow(
    "support-tickets",
    "Support tickets",
    "Triage requests, resolve them and verify with the requester.",
    "#d64545",
    ["New", "Triaging", "In progress", "Waiting", "Resolved"],
    [
      ["Bug", "#d64545"],
      ["Question", "#3b82c4"],
      ["Urgent", "#ea580c"],
    ],
    [
      ["New", "Acknowledge new tickets", "Question"],
      ["Triaging", "Reproduce the reported issue", "Bug"],
      ["In progress", "Apply the fix", "Bug"],
      ["Waiting", "Confirm with the requester", "Question"],
    ],
  ),
  flow(
    "sales-pipeline",
    "Simple sales pipeline",
    "Leads to won deals with a clear next step on every card.",
    "#3da35d",
    ["Leads", "Qualified", "Proposal", "Negotiation", "Won"],
    [
      ["Inbound", "#3b82c4"],
      ["Outbound", "#8b5cf6"],
      ["Hot", "#ea580c"],
    ],
    [
      ["Leads", "Qualify new leads", "Inbound"],
      ["Qualified", "Book discovery calls", "Hot"],
      ["Proposal", "Send the proposal", "Outbound"],
      ["Negotiation", "Agree final terms", "Hot"],
    ],
  ),
  flow(
    "event-planning",
    "Event planning",
    "Venue, speakers, promotion and day-of runbook in one flow.",
    "#8b5cf6",
    ["Ideas", "Planning", "Confirmed", "Promotion", "Done"],
    [
      ["Venue", "#3b82c4"],
      ["Speakers", "#c0265c"],
      ["Logistics", "#d97706"],
    ],
    [
      ["Ideas", "Define audience and format", "Venue"],
      ["Planning", "Book venue and speakers", "Speakers"],
      ["Confirmed", "Publish the agenda", "Logistics"],
      ["Promotion", "Announce the event", "Speakers"],
    ],
  ),
  flow(
    "retrospective",
    "Retrospective",
    "What went well, what to improve, and owned actions.",
    "#d97706",
    ["Went well", "Improve", "Actions", "Done"],
    [
      ["Team", "#3da35d"],
      ["Process", "#3b82c4"],
      ["Tools", "#8b5cf6"],
    ],
    [
      ["Went well", "Celebrate a win", "Team"],
      ["Improve", "Name one friction", "Process"],
      ["Actions", "Assign improvement actions", "Tools"],
      ["Done", "Review last retro actions", "Team"],
    ],
  ),
  flow(
    "roadmap-now-next-later",
    "Roadmap Now / Next / Later",
    "A lightweight roadmap without false dates.",
    "#176c52",
    ["Now", "Next", "Later", "Done"],
    [
      ["Product", "#3b82c4"],
      ["Platform", "#8b5cf6"],
      ["Growth", "#3da35d"],
    ],
    [
      ["Now", "Ship the current focus", "Product"],
      ["Next", "Validate the next bet", "Growth"],
      ["Later", "Explore future ideas", "Platform"],
      ["Done", "Share what shipped", "Product"],
    ],
  ),
);

/** Looks a template up by id; unknown ids return null, never a guess. */
export function getBoardTemplate(templateId: string): BoardTemplate | null {
  return BOARD_TEMPLATES.find((template) => template.id === templateId) ?? null;
}

export const userTemplateKindSchema = z.enum(["board", "card", "checklist"]);
export const userTemplatePayloadSchema = z
  .object({
    format: z.literal("flowboard-template/v1"),
    kind: userTemplateKindSchema,
    name: z.string().trim().min(1).max(100),
    description: z.string().max(500).default(""),
    board: boardTemplateObjectSchema
      .omit({ id: true, version: true, suggestedBoardName: true, accent: true })
      .superRefine(refineBoardTemplate)
      .optional(),
    card: z
      .object({
        title: z.string().trim().min(1).max(180),
        description: z.string().max(4000).default(""),
        labels: z.array(z.string().trim().min(1).max(32)).max(12).default([]),
        priority: z
          .enum(["none", "low", "medium", "high", "urgent"])
          .default("none"),
        checklist: z
          .array(z.string().trim().min(1).max(200))
          .max(100)
          .default([]),
      })
      .optional(),
    checklist: z
      .object({
        title: z.string().trim().min(1).max(100).default("Checklist"),
        items: z.array(z.string().trim().min(1).max(200)).min(1).max(100),
      })
      .optional(),
  })
  .superRefine((value, ctx) => {
    if (!value[value.kind])
      ctx.addIssue({
        code: "custom",
        message: "Template payload does not match its kind",
      });
  });
export type UserTemplatePayload = z.infer<typeof userTemplatePayloadSchema>;
export const createUserTemplateSchema = z.object({
  scope: z.enum(["private", "board"]).default("private"),
  boardId: z.string().uuid().nullable().optional(),
  payload: userTemplatePayloadSchema,
});
export const saveBoardTemplateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(500).default(""),
  scope: z.enum(["private", "board"]).default("private"),
  includeCards: z.boolean().default(false),
  includeAutomations: z.boolean().default(true),
  includeChecklists: z.boolean().default(true),
});
