import { randomBytes } from "node:crypto";
import argon2 from "argon2";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db, type Executor } from "../../platform/db/index.js";
import {
  boardActivity,
  boardAutomations,
  boardLabels,
  boards,
  cardComments,
  cardLabels,
  cards,
  checklistItems,
  columns,
  commentMentions,
  memberships,
  refreshSessions,
  users,
  workspaces,
} from "../../platform/db/schema.js";
import { allocateBoardSeq } from "../../platform/realtime/hub.js";

export const DEMO_EMAIL = "demo@flowboard.dev";
export const DEMO_BOARD_NAME = "Sprint 24 · Plataforma";
export const DEMO_WORKSPACE_NAME = "Platform Team";
const LEGACY_DEMO_BOARD_NAME = "Product Launch";

/**
 * Stable ids are the seed's identity. They let every startup recognise the
 * canonical sprint rows without relying on titles (which a visitor may edit)
 * and without ever adopting rows that belong to a real user's board.
 */
const stableId = (suffix: number) =>
  `f10b0a00-0b00-4000-a000-${suffix.toString().padStart(12, "0")}`;

export interface DemoTeamMember {
  key: string;
  id: string;
  email: string;
  displayName: string;
  role: "editor" | "viewer";
  discipline: string;
}

/**
 * Showcase teammates. Their passwords are random bytes generated on every
 * seed run and immediately hashed, so these accounts exist only to make
 * assignees, avatars and the Everyone filter real — nobody can sign in as
 * them and no new public credential is created.
 */
export const DEMO_TEAM: DemoTeamMember[] = [
  {
    key: "maya",
    id: stableId(101),
    email: "maya.chen@demo.flowboard.dev",
    displayName: "Maya Chen",
    role: "editor",
    discipline: "Product lead",
  },
  {
    key: "diego",
    id: stableId(102),
    email: "diego.ramirez@demo.flowboard.dev",
    displayName: "Diego Ramírez",
    role: "editor",
    discipline: "Frontend engineer",
  },
  {
    key: "sofia",
    id: stableId(103),
    email: "sofia.patel@demo.flowboard.dev",
    displayName: "Sofia Patel",
    role: "editor",
    discipline: "Backend engineer",
  },
  {
    key: "lucas",
    id: stableId(104),
    email: "lucas.meyer@demo.flowboard.dev",
    displayName: "Lucas Meyer",
    role: "editor",
    discipline: "Platform / DevOps",
  },
  {
    key: "ana",
    id: stableId(105),
    email: "ana.torres@demo.flowboard.dev",
    displayName: "Ana Torres",
    role: "editor",
    discipline: "QA & design",
  },
  {
    key: "noah",
    id: stableId(106),
    email: "noah.kim@demo.flowboard.dev",
    displayName: "Noah Kim",
    role: "viewer",
    discipline: "Stakeholder",
  },
];

export const DEMO_COLUMNS = [
  { key: "backlog", id: stableId(201), name: "Backlog" },
  { key: "ready", id: stableId(202), name: "Ready" },
  { key: "in-progress", id: stableId(203), name: "In progress" },
  { key: "in-review", id: stableId(204), name: "In review" },
  { key: "qa", id: stableId(205), name: "QA" },
  { key: "done", id: stableId(206), name: "Done" },
] as const;

export type DemoColumnKey = (typeof DEMO_COLUMNS)[number]["key"];

export const DEMO_LABELS = [
  { name: "Feature", color: "#3da35d" },
  { name: "Bug", color: "#d64545" },
  { name: "Design", color: "#8b5cf6" },
  { name: "Backend", color: "#3b82c4" },
  { name: "Frontend", color: "#0f9b8e" },
  { name: "DevOps", color: "#d97706" },
  { name: "Security", color: "#c0265c" },
  { name: "Docs", color: "#64748b" },
  { name: "Urgent", color: "#ea580c" },
].map((label, index) => ({ ...label, id: stableId(301 + index) }));

export interface DemoCard {
  id: string;
  column: DemoColumnKey;
  title: string;
  description?: string;
  labels: string[];
  /** Team key, "demo" for the public account, or null when unassigned. */
  assignee: string | null;
  /** Days relative to the seed run; null keeps the card dateless. */
  dueOffsetDays: number | null;
}

const card = (
  index: number,
  column: DemoColumnKey,
  title: string,
  labels: string[],
  assignee: string | null,
  dueOffsetDays: number | null,
  description?: string,
): DemoCard => ({
  id: stableId(401 + index),
  column,
  title,
  labels,
  assignee,
  dueOffsetDays,
  description,
});

/**
 * Sprint 24 · Plataforma — a two-week platform sprint frozen mid-flight:
 * work in every stage, a few cards overdue, some due today/tomorrow, and a
 * couple still unassigned in the backlog, exactly like a real board.
 */
export const DEMO_CARDS: DemoCard[] = [
  // Backlog — groomed, not yet committed.
  card(
    0,
    "backlog",
    "Spike: evaluate Redis pub/sub for multi-instance realtime",
    ["Backend", "Feature"],
    "sofia",
    9,
    "Phase 2 needs presence and board events to survive more than one API instance. Compare Redis pub/sub against Postgres LISTEN/NOTIFY for fan-out, ordering and operational cost.\n\nAcceptance criteria:\n- Written recommendation with failure modes for each option\n- Presence TTL and single-use socket tickets sketched\n- Redis stays optional, with the in-memory fallback intact",
  ),
  card(
    1,
    "backlog",
    "Design empty states for boards, columns and search",
    ["Design", "Frontend"],
    "maya",
    7,
    "First-run boards and zero-result searches still feel unfinished. Design calm, on-brand empty states with one clear next action each, in light and dark themes.",
  ),
  card(
    2,
    "backlog",
    "Add CSV export for board cards",
    ["Feature", "Backend"],
    null,
    null,
    "Let owners export columns, cards, labels, assignees and due dates as CSV for sprint reporting. Stream the response instead of building the whole file in memory.",
  ),
  card(
    3,
    "backlog",
    "Audit keyboard shortcuts and focus order",
    ["Design", "Frontend"],
    null,
    8,
    "Walk the whole board with only a keyboard: column composer, card dialog, filters and menus. Log every focus trap or invisible focus ring as a follow-up bug.",
  ),
  // Ready — refined and sized for this sprint.
  card(
    4,
    "ready",
    "Implement saved filters per board",
    ["Feature", "Frontend"],
    "diego",
    2,
    "Persist label + assignee + overdue combinations as named views (e.g. “My reviews”, “At risk”) in local storage first; server sync is a later story.\n\nAcceptance criteria:\n- Create, rename and delete a saved view\n- Active view survives reload\n- Clearing filters returns to the full board",
  ),
  card(
    5,
    "ready",
    "Harden refresh-token rotation race tests",
    ["Security", "Backend"],
    "sofia",
    0,
    "Two concurrent refreshes with the same token must produce exactly one winner. Add a deterministic concurrency test around the atomic conditional update so the guarantee cannot regress silently.",
  ),
  card(
    6,
    "ready",
    "Document the GHCR rollback runbook",
    ["Docs", "DevOps"],
    "lucas",
    1,
    "Step-by-step rollback for the hosted demo: pin the previous image tag, restore the database backup when a migration is not reversible, and verify /ready before reopening traffic.",
  ),
  // In progress — the sprint's centre of gravity.
  card(
    7,
    "in-progress",
    "Build realtime presence avatars with heartbeat",
    ["Feature", "Backend"],
    "sofia",
    1,
    "Show who is looking at the board right now. Sockets heartbeat every 20s; presence expires after 45s without one.\n\nAcceptance criteria:\n- Second client sees the avatar within a second of joining\n- Closing the tab removes the avatar without a refresh\n- Presence never leaks across boards",
  ),
  card(
    8,
    "in-progress",
    "Fix drag preview jitter on Safari",
    ["Bug", "Urgent"],
    "diego",
    -1,
    "The DragOverlay stutters and lags behind the pointer on Safari 17 when the board is scrolled horizontally. Likely a transform/paint issue with the card shadow — profile before guessing.",
  ),
  card(
    9,
    "in-progress",
    "Polish the ghost-column composer animation",
    ["Design", "Frontend"],
    "ana",
    0,
    "The dashed add-column frame should morph into the inline composer without a layout jump, and the new column should ease in while the ghost frame slides right. Respect prefers-reduced-motion.",
  ),
  card(
    10,
    "in-progress",
    "Add board activity feed API",
    ["Backend", "Feature"],
    "sofia",
    3,
    "Record card created/moved/edited events with actor and timestamp, exposed as a paginated endpoint. This unblocks the activity panel planned for Phase 3.\n\nAcceptance criteria:\n- Events written in the same transaction as the mutation\n- Cursor pagination, newest first\n- Members only; viewers can read",
  ),
  card(
    11,
    "in-progress",
    "Instrument API latency and error budgets",
    ["DevOps", "Backend"],
    "lucas",
    4,
    "Emit p50/p95 latency and 5xx rate per route from the structured logs, with an alert when the error budget burns faster than 2% per day.",
  ),
  // In review — waiting on eyes, not code.
  card(
    12,
    "in-review",
    "Review fractional ordering rebalance thresholds",
    ["Backend"],
    "sofia",
    1,
    "Confirm the gap threshold that triggers a column rebalance keeps ordering stable under rapid drag-and-drop, and that stale-version moves still return 409 instead of overwriting.",
  ),
  card(
    13,
    "in-review",
    "Accessibility pass on dialogs and menus",
    ["Design", "Frontend"],
    "diego",
    0,
    "Focus trap, Escape handling, aria labels and visible focus for the card dialog, column menu and invite flow. Checked with keyboard only and a screen reader.",
  ),
  card(
    14,
    "in-review",
    "Group Dependabot updates by ecosystem",
    ["DevOps", "Security"],
    "lucas",
    -2,
    "Weekly grouped PRs for npm and GitHub Actions so security bumps land fast without drowning the repo in single-dependency noise. Pin action SHAs stay mandatory.",
  ),
  card(
    15,
    "in-review",
    "Copy pass on the invite and onboarding flow",
    ["Design", "Docs"],
    "noah",
    2,
    "Stakeholder review of invite email copy, role descriptions (editor vs viewer) and the first-board empty state. Flag anything a new teammate would misread.",
  ),
  // QA — verifying before it ships.
  card(
    16,
    "qa",
    "Verify invitation expiry and role downgrade",
    ["Bug", "Security"],
    "ana",
    -1,
    "Expired invite links must fail closed, and accepting an invite as viewer must not grant edit rights through the API or the socket. Test both paths end to end.",
  ),
  card(
    17,
    "qa",
    "Test mobile column snap scrolling",
    ["Frontend", "Design"],
    "ana",
    1,
    "On a 390px viewport each column should snap cleanly, the ghost column stays reachable, and filters wrap without pushing the board off-screen.",
  ),
  card(
    18,
    "qa",
    "Load-test websocket reconnect storms",
    ["Backend", "DevOps"],
    "lucas",
    5,
    "Simulate 200 clients reconnecting after an API restart: tickets stay single-use, rooms rejoin cleanly, and the board resyncs without a full reload storm.",
  ),
  // Done — shipped this sprint. Dateless on purpose: finished work should
  // not count as overdue in the board stats.
  card(
    19,
    "done",
    "Ship design tokens and dark-mode theme swap",
    ["Design", "Frontend"],
    "diego",
    null,
    "Semantic tokens for surface, ink, accent and state colours; dark mode is a token swap under .dark instead of per-selector overrides.",
  ),
  card(
    20,
    "done",
    "Add /ready health check with database probe",
    ["Backend", "DevOps"],
    "sofia",
    null,
    "Liveness (/health) no longer pretends the database is fine: /ready probes Postgres and Compose healthchecks point at it.",
  ),
  card(
    21,
    "done",
    "Prepare the sprint demo script and dataset",
    ["Docs", "Feature"],
    "demo",
    null,
    "Seed a realistic mid-sprint board — team, labels, due dates and work in every column — so the public demo shows Flowboard the way a real team leaves it on a Wednesday.",
  ),
];

export interface DemoActivity {
  id: string;
  /** Team key, "demo" for the public account. */
  actor: string;
  entityType: "card" | "column" | "member";
  /** Index into DEMO_CARDS / DEMO_COLUMNS, or the actor for members. */
  cardIndex?: number;
  columnKey?: DemoColumnKey;
  action:
    | "card.created"
    | "card.updated"
    | "card.moved"
    | "column.created"
    | "member.joined";
  metadata: Record<string, string | string[] | null>;
  /** Minutes before the seed run; refreshed on every run like due dates. */
  minutesAgo: number;
}

const demoActivity = (
  index: number,
  entry: Omit<DemoActivity, "id">,
): DemoActivity => ({ id: stableId(501 + index), ...entry });

/**
 * The sprint's story so far, newest last. Stable ids + refreshed
 * relative timestamps keep the panel alive on every restart; visitor
 * entries are never touched by the refresh.
 */
export const DEMO_ACTIVITY: DemoActivity[] = [
  demoActivity(0, {
    actor: "maya",
    entityType: "member",
    action: "member.joined",
    metadata: { memberName: "Maya Chen", role: "editor" },
    minutesAgo: 60 * 24 * 6,
  }),
  demoActivity(1, {
    actor: "sofia",
    entityType: "member",
    action: "member.joined",
    metadata: { memberName: "Sofia Patel", role: "editor" },
    minutesAgo: 60 * 24 * 6 - 35,
  }),
  demoActivity(2, {
    actor: "maya",
    entityType: "column",
    columnKey: "in-review",
    action: "column.created",
    metadata: { name: "In review" },
    minutesAgo: 60 * 24 * 5,
  }),
  demoActivity(3, {
    actor: "sofia",
    entityType: "card",
    cardIndex: 10,
    action: "card.created",
    metadata: {
      title: "Add board activity feed API",
      columnName: "Ready",
      assigneeName: "Sofia Patel",
    },
    minutesAgo: 60 * 24 * 4,
  }),
  demoActivity(4, {
    actor: "diego",
    entityType: "card",
    cardIndex: 8,
    action: "card.created",
    metadata: {
      title: "Fix drag preview jitter on Safari",
      columnName: "Backlog",
      assigneeName: "Diego Ramírez",
    },
    minutesAgo: 60 * 24 * 3 + 120,
  }),
  demoActivity(5, {
    actor: "sofia",
    entityType: "card",
    cardIndex: 7,
    action: "card.moved",
    metadata: {
      title: "Build realtime presence avatars with heartbeat",
      fromColumnName: "Ready",
      toColumnName: "In progress",
    },
    minutesAgo: 60 * 24 * 2 + 180,
  }),
  demoActivity(6, {
    actor: "ana",
    entityType: "card",
    cardIndex: 9,
    action: "card.updated",
    metadata: {
      title: "Polish the ghost-column composer animation",
      changedFields: ["description", "dueDate"],
      assigneeName: null,
    },
    minutesAgo: 60 * 26,
  }),
  demoActivity(7, {
    actor: "diego",
    entityType: "card",
    cardIndex: 8,
    action: "card.moved",
    metadata: {
      title: "Fix drag preview jitter on Safari",
      fromColumnName: "Ready",
      toColumnName: "In progress",
    },
    minutesAgo: 60 * 9,
  }),
  demoActivity(8, {
    actor: "lucas",
    entityType: "card",
    cardIndex: 18,
    action: "card.moved",
    metadata: {
      title: "Load-test websocket reconnect storms",
      fromColumnName: "In progress",
      toColumnName: "QA",
    },
    minutesAgo: 60 * 5,
  }),
  demoActivity(9, {
    actor: "ana",
    entityType: "card",
    cardIndex: 16,
    action: "card.updated",
    metadata: {
      title: "Verify invitation expiry and role downgrade",
      changedFields: ["assignee"],
      assigneeName: "Ana Torres",
    },
    minutesAgo: 60 * 3,
  }),
  demoActivity(10, {
    actor: "sofia",
    entityType: "card",
    cardIndex: 10,
    action: "card.moved",
    metadata: {
      title: "Add board activity feed API",
      fromColumnName: "Ready",
      toColumnName: "In progress",
    },
    minutesAgo: 95,
  }),
  demoActivity(11, {
    actor: "maya",
    entityType: "card",
    cardIndex: 1,
    action: "card.updated",
    metadata: {
      title: "Design empty states for boards, columns and search",
      changedFields: ["labels"],
      assigneeName: null,
    },
    minutesAgo: 42,
  }),
  demoActivity(12, {
    actor: "demo",
    entityType: "card",
    cardIndex: 21,
    action: "card.moved",
    metadata: {
      title: "Prepare the sprint demo script and dataset",
      fromColumnName: "QA",
      toColumnName: "Done",
    },
    minutesAgo: 18,
  }),
];

export interface DemoComment {
  id: string;
  /** Index into DEMO_CARDS. */
  cardIndex: number;
  /** Team key, or "demo" for the public account. */
  author: string;
  body: string;
  /** Team keys / "demo" mentioned in the body as "@Display Name". */
  mentions: string[];
  /** Minutes before the seed run; refreshed on every run. */
  minutesAgo: number;
  editedMinutesAgo?: number;
}

const demoComment = (
  index: number,
  entry: Omit<DemoComment, "id">,
): DemoComment => ({ id: stableId(701 + index), ...entry });

/**
 * The sprint conversation: sixteen comments across eight cards, with
 * structured mentions, one edited comment and a viewer (Noah) taking
 * part — viewers comment too. Timestamps interleave with
 * DEMO_ACTIVITY so the panel tells one coherent story. Canonical
 * rows refresh on every seed run; visitor comments are never touched.
 */
export const DEMO_COMMENTS: DemoComment[] = [
  demoComment(0, {
    cardIndex: 7,
    author: "sofia",
    body: "Presence heartbeat is in: sockets ping every 20s and the avatar expires after 45s without one. @Ana Torres, could you try the two-tab case in QA?",
    mentions: ["ana"],
    minutesAgo: 60 * 30,
  }),
  demoComment(1, {
    cardIndex: 7,
    author: "ana",
    body: "Two tabs look right — closing one keeps the avatar, closing both removes it within a second. @Sofia Patel, the reconnect case is the only one I still want to poke at.",
    mentions: ["sofia"],
    minutesAgo: 60 * 28,
  }),
  demoComment(2, {
    cardIndex: 7,
    author: "maya",
    body: "This is exactly the polish the demo needed. Ship it once the reconnect check passes.",
    mentions: [],
    minutesAgo: 60 * 26 + 20,
  }),
  demoComment(3, {
    cardIndex: 8,
    author: "diego",
    body: "Profiled it: the jitter is the card shadow repainting on every transform frame in Safari. Dropping the shadow while dragging fixes the preview without touching the resting cards.",
    mentions: [],
    minutesAgo: 60 * 10,
  }),
  demoComment(4, {
    cardIndex: 8,
    author: "ana",
    body: "@Diego Ramírez, confirmed on Safari 17 — smooth now, even with the board scrolled sideways. One more pass on the overlay rotation and I will sign it off.",
    mentions: ["diego"],
    minutesAgo: 60 * 8 + 15,
  }),
  demoComment(5, {
    cardIndex: 10,
    author: "sofia",
    body: "Activity rows are written in the same transaction as the mutation, so a rollback can never leave a phantom entry. Cursor pagination is newest-first on (created_at, id).",
    mentions: [],
    minutesAgo: 60 * 4 + 40,
  }),
  demoComment(6, {
    cardIndex: 10,
    author: "lucas",
    body: "@Sofia Patel, does the feed survive a card being deleted? The demo story falls apart if history vanishes with the card.",
    mentions: ["sofia"],
    minutesAgo: 60 * 4 + 5,
  }),
  demoComment(7, {
    cardIndex: 10,
    author: "sofia",
    body: "It does — entity_id has no foreign key and the metadata snapshots the title and column, so deleted cards stay readable. Moved this to In progress.",
    mentions: [],
    minutesAgo: 100,
    editedMinutesAgo: 96,
  }),
  demoComment(8, {
    cardIndex: 13,
    author: "diego",
    body: "Keyboard walk done: dialog focus trap, Escape and visible rings all check out. @Ana Torres, the invite flow still needs a screen-reader pass.",
    mentions: ["ana"],
    minutesAgo: 60 * 7,
  }),
  demoComment(9, {
    cardIndex: 13,
    author: "noah",
    body: "From the stakeholder side this reads clearly — role descriptions included. No copy changes from me.",
    mentions: [],
    minutesAgo: 60 * 6 + 30,
  }),
  demoComment(10, {
    cardIndex: 16,
    author: "ana",
    body: "Expired invite links fail closed. @Sofia Patel, I am checking the viewer-downgrade path through the socket next — that is the sneaky one.",
    mentions: ["sofia"],
    minutesAgo: 60 * 3 + 20,
  }),
  demoComment(11, {
    cardIndex: 16,
    author: "sofia",
    body: "Socket tickets re-check membership on join, so a downgraded viewer cannot write through a stale connection. Covered by the realtime tests.",
    mentions: [],
    minutesAgo: 60 * 2 + 45,
  }),
  demoComment(12, {
    cardIndex: 1,
    author: "maya",
    body: "Empty-state sketches are ready for boards, columns and zero-result search. @Diego Ramírez, the dark variants reuse the Phase 1 tokens, so no new colours.",
    mentions: ["diego"],
    minutesAgo: 55,
  }),
  demoComment(13, {
    cardIndex: 1,
    author: "diego",
    body: "Love the calm tone. I will wire the search one first — it is the state people hit most.",
    mentions: [],
    minutesAgo: 38,
  }),
  demoComment(14, {
    cardIndex: 18,
    author: "lucas",
    body: "Reconnect storm simulated: 200 clients after an API restart, tickets stayed single-use and rooms rejoined cleanly. @Maya Chen, numbers are in the runbook draft.",
    mentions: ["maya"],
    minutesAgo: 60 * 5 + 25,
  }),
  demoComment(15, {
    cardIndex: 4,
    author: "diego",
    body: "@Maya Chen, saved filters will live in local storage first, exactly as scoped. Server sync stays a later story.",
    mentions: ["maya"],
    minutesAgo: 60 * 12,
  }),
];

export interface DemoChecklistItem {
  id: string;
  /** Index into DEMO_CARDS. */
  cardIndex: number;
  title: string;
  done: boolean;
  /** Team key / "demo" who completed it; null while open. */
  doneBy: string | null;
  /** Minutes before the seed run; refreshed on every run. */
  doneMinutesAgo: number | null;
}

const demoChecklistItem = (
  index: number,
  entry: Omit<DemoChecklistItem, "id">,
): DemoChecklistItem => ({ id: stableId(901 + index), ...entry });

/**
 * Acceptance checklists on six cards, taken from their descriptions:
 * Backlog/Ready untouched, In progress and QA partially done, Done
 * fully ticked — so card-face progress tells the sprint story at a
 * glance. Canonical rows refresh on every seed run; visitor items
 * are never touched.
 */
export const DEMO_CHECKLIST: DemoChecklistItem[] = [
  // Backlog spike (card 0): scoped, nothing started.
  demoChecklistItem(0, {
    cardIndex: 0,
    title: "Written recommendation with failure modes for each option",
    done: false,
    doneBy: null,
    doneMinutesAgo: null,
  }),
  demoChecklistItem(1, {
    cardIndex: 0,
    title: "Presence TTL and single-use socket tickets sketched",
    done: false,
    doneBy: null,
    doneMinutesAgo: null,
  }),
  demoChecklistItem(2, {
    cardIndex: 0,
    title: "Redis stays optional, in-memory fallback intact",
    done: false,
    doneBy: null,
    doneMinutesAgo: null,
  }),
  // Ready saved filters (card 4): refined, not started.
  demoChecklistItem(3, {
    cardIndex: 4,
    title: "Create, rename and delete a saved view",
    done: false,
    doneBy: null,
    doneMinutesAgo: null,
  }),
  demoChecklistItem(4, {
    cardIndex: 4,
    title: "Active view survives reload",
    done: false,
    doneBy: null,
    doneMinutesAgo: null,
  }),
  demoChecklistItem(5, {
    cardIndex: 4,
    title: "Clearing filters returns to the full board",
    done: false,
    doneBy: null,
    doneMinutesAgo: null,
  }),
  // In progress presence (card 7): heartbeat + two-tab case verified
  // in the comments; the reconnect check is what remains.
  demoChecklistItem(6, {
    cardIndex: 7,
    title: "Second client sees the avatar within a second of joining",
    done: true,
    doneBy: "sofia",
    doneMinutesAgo: 60 * 30,
  }),
  demoChecklistItem(7, {
    cardIndex: 7,
    title: "Closing the tab removes the avatar without a refresh",
    done: true,
    doneBy: "ana",
    doneMinutesAgo: 60 * 28,
  }),
  demoChecklistItem(8, {
    cardIndex: 7,
    title: "Presence never leaks across boards",
    done: false,
    doneBy: null,
    doneMinutesAgo: null,
  }),
  // In progress activity API (card 10): transaction + pagination
  // landed per the thread; the members-only check is the last step.
  demoChecklistItem(9, {
    cardIndex: 10,
    title: "Events written in the same transaction as the mutation",
    done: true,
    doneBy: "sofia",
    doneMinutesAgo: 60 * 4 + 40,
  }),
  demoChecklistItem(10, {
    cardIndex: 10,
    title: "Cursor pagination, newest first",
    done: true,
    doneBy: "sofia",
    doneMinutesAgo: 60 * 4 + 20,
  }),
  demoChecklistItem(11, {
    cardIndex: 10,
    title: "Members only; viewers can read",
    done: false,
    doneBy: null,
    doneMinutesAgo: null,
  }),
  // QA invitation expiry (card 16): expired links verified; the
  // viewer socket path is being checked in the comments.
  demoChecklistItem(12, {
    cardIndex: 16,
    title: "Expired invite links fail closed",
    done: true,
    doneBy: "ana",
    doneMinutesAgo: 60 * 3 + 20,
  }),
  demoChecklistItem(13, {
    cardIndex: 16,
    title: "Viewer invite grants no card edits through the API",
    done: true,
    doneBy: "ana",
    doneMinutesAgo: 60 * 3,
  }),
  demoChecklistItem(14, {
    cardIndex: 16,
    title: "Viewer cannot write through a stale socket",
    done: false,
    doneBy: null,
    doneMinutesAgo: null,
  }),
  // Done demo dataset (card 21): shipped, everything ticked.
  demoChecklistItem(15, {
    cardIndex: 21,
    title: "Team, labels and due dates seeded",
    done: true,
    doneBy: "demo",
    doneMinutesAgo: 60 * 6,
  }),
  demoChecklistItem(16, {
    cardIndex: 21,
    title: "Work in every column, mid-sprint",
    done: true,
    doneBy: "demo",
    doneMinutesAgo: 60 * 5,
  }),
  demoChecklistItem(17, {
    cardIndex: 21,
    title: "Canonical comments and activity tell one story",
    done: true,
    doneBy: "demo",
    doneMinutesAgo: 60 * 2,
  }),
  demoChecklistItem(18, {
    cardIndex: 21,
    title: "Demo script rehearsed end to end",
    done: true,
    doneBy: "demo",
    doneMinutesAgo: 25,
  }),
];

/**
 * Phase 3d canonical trash: two individually archived cards plus one
 * archived column from last sprint, so Archived items tells the same
 * story as the board. The visible sprint stays exactly the 22 active
 * DEMO_CARDS; these rows only ever appear in the trash.
 *
 * Refresh criterion (see docs/features.md, Archive and trash):
 * canonical archived rows are restored to their archived state on
 * every seed run (a visitor restoring one sees it back in the trash
 * after a restart, like canonical checklist items), visitor-archived
 * rows are never touched, and a canonical archived row a visitor
 * deleted permanently is NOT resurrected — permanent deletion from
 * the trash is final, detected via its card.deleted/column.deleted
 * activity entry. Visitor edits to canonical titles are preserved.
 */
export const DEMO_ARCHIVED_COLUMN = {
  id: stableId(207),
  name: "Sprint 23",
  archivedBy: "demo",
  archivedMinutesAgo: 60 * 24 * 6,
} as const;

export interface DemoArchivedCard {
  id: string;
  /** Active column key, or "archived-column" for Sprint 23 cards. */
  column: DemoColumnKey | "archived-column";
  title: string;
  description: string;
  labels: string[];
  assignee: string | null;
  /** Null for cards archived with their column. */
  archivedBy: string | null;
  archivedMinutesAgo: number | null;
}

export const DEMO_ARCHIVED_CARDS: DemoArchivedCard[] = [
  {
    id: stableId(1101),
    column: "done",
    title: "Retire the legacy board export endpoint",
    description:
      "The v1 CSV endpoint is superseded by the streaming export. Removed after two sprints with zero traffic, then archived so the decision stays findable.",
    labels: ["Backend", "Docs"],
    assignee: "sofia",
    archivedBy: "maya",
    archivedMinutesAgo: 60 * 24 * 2,
  },
  {
    id: stableId(1102),
    column: "backlog",
    title: "Spike: board templates for onboarding",
    description:
      "Descoped from Sprint 24: templates wait until saved filters land. Archived instead of deleted so the research links survive.",
    labels: ["Feature", "Design"],
    assignee: "maya",
    archivedBy: "maya",
    archivedMinutesAgo: 60 * 30,
  },
  {
    id: stableId(1103),
    column: "archived-column",
    title: "Ship scalable realtime with optional Redis",
    description:
      "Sequenced events, presence with TTL and single-use socket tickets, with the in-memory fallback intact for the single-instance demo.",
    labels: ["Backend", "Feature"],
    assignee: "sofia",
    archivedBy: null,
    archivedMinutesAgo: null,
  },
  {
    id: stableId(1104),
    column: "archived-column",
    title: "Backfill the activity log for legacy boards",
    description:
      "Boards created before Phase 3a start with an empty timeline; the backfill writes a single board-created entry instead of inventing history.",
    labels: ["Backend"],
    assignee: "lucas",
    archivedBy: null,
    archivedMinutesAgo: null,
  },
];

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

/**
 * Due dates are stored at 18:00 UTC on the target calendar day: the UTC date
 * matches the offset (so overdue/today logic agrees) while the local date
 * still matches for the Americas and Europe.
 */
export function demoDueDate(now: Date, offsetDays: number | null): Date | null {
  if (offsetDays === null) return null;
  // "Today" is the demo's home calendar day, not the UTC day: in the
  // evening in Mexico City UTC has already rolled over, and seeding
  // from the UTC date would shift every due date a day late (the
  // board would show 2 due today / 1 overdue instead of 3 / 3).
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Mexico_City",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: string) =>
    Number(parts.find((entry) => entry.type === type)?.value);
  return new Date(
    Date.UTC(
      part("year"),
      part("month") - 1,
      part("day") + offsetDays,
      // Midday UTC keeps the viewer's local calendar date aligned with the
      // intended offset across the widest range of timezones.
      12,
    ),
  );
}

export interface DemoSeedResult {
  boardId: string;
  /** True when this run created/adopted the board; false on refresh runs. */
  initialized: boolean;
  columns: number;
  cards: number;
  comments: number;
  checklistItems: number;
  archivedCards: number;
  archivedColumns: number;
  automations: number;
  labels: number;
  members: number;
}

async function upsertDemoAccount(
  tx: Executor,
  passwordHash: string,
): Promise<{ id: string }> {
  const [user] = await tx
    .insert(users)
    .values({
      email: DEMO_EMAIL,
      displayName: "Flowboard Demo",
      passwordHash,
    })
    .onConflictDoUpdate({
      target: users.email,
      set: { displayName: "Flowboard Demo", passwordHash },
    })
    .returning({ id: users.id });
  if (!user) throw new Error("Could not seed the demo account");
  return user;
}

/**
 * Ensures a showcase teammate exists. If the reserved email (or stable id)
 * is already taken by a different account, that account is left completely
 * untouched and the teammate is skipped rather than hijacked.
 */
async function ensureTeamMember(
  tx: Executor,
  member: DemoTeamMember,
  passwordHash: string,
): Promise<string | null> {
  const [inserted] = await tx
    .insert(users)
    .values({
      id: member.id,
      email: member.email,
      displayName: member.displayName,
      passwordHash,
    })
    .onConflictDoNothing()
    .returning({ id: users.id });
  if (inserted) return inserted.id;

  const [existing] = await tx
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.id, member.id))
    .limit(1);
  if (!existing || existing.email !== member.email) return null;
  await tx
    .update(users)
    .set({ displayName: member.displayName, passwordHash })
    .where(eq(users.id, member.id));
  return member.id;
}

/**
 * Seeds (or refreshes) the public demo sprint board.
 *
 * Behaviour, by design:
 * - Only the demo account's own workspace is ever touched. Real users'
 *   boards, and other boards in the demo workspace, are left alone.
 * - First run on an empty database creates the board. First run over the
 *   legacy demo ("Product Launch") adopts that board in place and replaces
 *   its columns/cards/labels with the sprint dataset — no volume reset and
 *   no duplicate board. If neither board exists, a fresh sprint board is
 *   created next to whatever else the demo workspace holds.
 * - Later runs recognise the board by its stable column ids and only
 *   refresh what keeps the showcase alive: canonical cards get fresh
 *   relative due dates, and any canonical column/card/label/member a
 *   visitor deleted is restored. Visitor edits, extra cards, extra columns
 *   and renames are preserved.
 * - Deleting every canonical column is the reset switch: the next run
 *   treats the board as uninitialised and rebuilds the dataset.
 */
export async function seedDemoSprint(options: {
  demoPassword: string;
  now?: Date;
}): Promise<DemoSeedResult> {
  const now = options.now ?? new Date();
  // Hash before opening the transaction so argon2 never holds the lock.
  const [demoPasswordHash, ...teamPasswordHashes] = await Promise.all([
    argon2.hash(options.demoPassword),
    ...DEMO_TEAM.map(() => argon2.hash(randomBytes(32).toString("base64url"))),
  ]);

  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('flowboard-demo-sprint-seed'))`,
    );
    const demoUser = await upsertDemoAccount(tx, demoPasswordHash as string);

    const teamIds = new Map<string, string>();
    for (const [index, member] of DEMO_TEAM.entries()) {
      const id = await ensureTeamMember(
        tx,
        member,
        teamPasswordHashes[index] as string,
      );
      if (id) teamIds.set(member.key, id);
    }

    // Locate the managed board: canonical columns inside a demo-owned
    // workspace win; otherwise adopt the legacy/sprint board by name.
    const canonicalColumns = await tx
      .select({ id: columns.id, boardId: columns.boardId })
      .from(columns)
      .innerJoin(boards, eq(boards.id, columns.boardId))
      .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
      .where(
        and(
          eq(workspaces.ownerId, demoUser.id),
          inArray(
            columns.id,
            DEMO_COLUMNS.map((column) => column.id),
          ),
        ),
      );

    let boardId = canonicalColumns[0]?.boardId;
    let workspaceId: string | undefined;
    if (!boardId) {
      const demoBoards = await tx
        .select({
          id: boards.id,
          name: boards.name,
          workspaceId: boards.workspaceId,
        })
        .from(boards)
        .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
        .where(eq(workspaces.ownerId, demoUser.id))
        .orderBy(asc(boards.createdAt));
      const adoptable = demoBoards.find(
        (board) =>
          board.name === DEMO_BOARD_NAME ||
          board.name === LEGACY_DEMO_BOARD_NAME,
      );
      if (adoptable) {
        boardId = adoptable.id;
        workspaceId = adoptable.workspaceId;
      } else {
        const [workspace] = await tx
          .select({ id: workspaces.id })
          .from(workspaces)
          .where(eq(workspaces.ownerId, demoUser.id))
          .orderBy(asc(workspaces.id))
          .limit(1);
        workspaceId =
          workspace?.id ??
          (
            await tx
              .insert(workspaces)
              .values({ name: DEMO_WORKSPACE_NAME, ownerId: demoUser.id })
              .returning({ id: workspaces.id })
          )[0]?.id;
        if (!workspaceId) throw new Error("Could not seed demo workspace");
        const [board] = await tx
          .insert(boards)
          .values({ workspaceId, name: DEMO_BOARD_NAME })
          .returning({ id: boards.id });
        if (!board) throw new Error("Could not seed demo board");
        boardId = board.id;
      }
    }
    if (!workspaceId) {
      const [board] = await tx
        .select({ workspaceId: boards.workspaceId })
        .from(boards)
        .where(eq(boards.id, boardId))
        .limit(1);
      workspaceId = board?.workspaceId;
    }

    const alreadyInitialized = canonicalColumns.some(
      (column) => column.boardId === boardId,
    );
    if (!alreadyInitialized) {
      // Adoption/creation: replace the old demo contents wholesale. Only
      // this board's columns (cascading to cards) and labels go; memberships
      // and every other board stay untouched.
      await tx.delete(columns).where(eq(columns.boardId, boardId));
      await tx.delete(boardLabels).where(eq(boardLabels.boardId, boardId));
      await tx
        .update(boards)
        .set({ name: DEMO_BOARD_NAME })
        .where(eq(boards.id, boardId));
      // The board list opens the oldest board first; make sure the sprint
      // is what a demo visitor lands on even if other demo boards exist.
      const [oldest] = await tx
        .select({ id: boards.id, createdAt: boards.createdAt })
        .from(boards)
        .innerJoin(workspaces, eq(workspaces.id, boards.workspaceId))
        .where(eq(workspaces.ownerId, demoUser.id))
        .orderBy(asc(boards.createdAt))
        .limit(1);
      if (oldest && oldest.id !== boardId)
        await tx
          .update(boards)
          .set({ createdAt: new Date(oldest.createdAt.getTime() - 1000) })
          .where(eq(boards.id, boardId));
      if (workspaceId)
        await tx
          .update(workspaces)
          .set({ name: DEMO_WORKSPACE_NAME })
          .where(eq(workspaces.id, workspaceId));
    }

    // Memberships: demo owner plus the showcase team.
    await tx
      .insert(memberships)
      .values({ userId: demoUser.id, boardId, role: "owner" })
      .onConflictDoUpdate({
        target: [memberships.userId, memberships.boardId],
        set: { role: "owner" },
      });
    for (const member of DEMO_TEAM) {
      const userId = teamIds.get(member.key);
      if (!userId) continue;
      await tx
        .insert(memberships)
        .values({ userId, boardId, role: member.role })
        .onConflictDoUpdate({
          target: [memberships.userId, memberships.boardId],
          set: { role: member.role },
        });
    }

    // Passwords were just re-synced above; revoke existing refresh
    // sessions so rotating DEMO_PASSWORD actually signs old sessions out.
    const seededUserIds = [demoUser.id, ...teamIds.values()];
    await tx
      .update(refreshSessions)
      .set({ revokedAt: new Date() })
      .where(
        and(
          inArray(refreshSessions.userId, seededUserIds),
          sql`${refreshSessions.revokedAt} is null`,
        ),
      );

    // Labels are identified by name within the board, so a label a visitor
    // recreated by hand is reused instead of duplicated.
    const labelIds = new Map<string, string>();
    const existingLabels = await tx
      .select({ id: boardLabels.id, name: boardLabels.name })
      .from(boardLabels)
      .where(eq(boardLabels.boardId, boardId));
    for (const label of existingLabels) labelIds.set(label.name, label.id);
    for (const label of DEMO_LABELS) {
      if (labelIds.has(label.name)) continue;
      const [inserted] = await tx
        .insert(boardLabels)
        .values({ id: label.id, boardId, name: label.name, color: label.color })
        .onConflictDoNothing()
        .returning({ id: boardLabels.id });
      if (inserted) {
        labelIds.set(label.name, inserted.id);
        continue;
      }
      // Stable id already used elsewhere: fall back to a fresh id rather
      // than touching the other board's label.
      const [fallback] = await tx
        .insert(boardLabels)
        .values({ boardId, name: label.name, color: label.color })
        .onConflictDoNothing()
        .returning({ id: boardLabels.id });
      if (fallback) labelIds.set(label.name, fallback.id);
    }

    // Columns: restore any canonical column a visitor deleted; existing
    // ones keep their (possibly renamed/reordered) state.
    const columnIds = new Map<DemoColumnKey, string>();
    const existingColumns = await tx
      .select({ id: columns.id, name: columns.name })
      .from(columns)
      .where(eq(columns.boardId, boardId));
    const existingColumnIds = new Set(existingColumns.map((c) => c.id));
    for (const [index, column] of DEMO_COLUMNS.entries()) {
      if (existingColumnIds.has(column.id)) {
        columnIds.set(column.key, column.id);
        continue;
      }
      const [inserted] = await tx
        .insert(columns)
        .values({
          id: column.id,
          boardId,
          name: column.name,
          order: (index + 1) * 1024,
          wipLimit:
            column.key === "in-progress"
              ? 5
              : column.key === "in-review"
                ? 4
                : column.key === "qa"
                  ? 3
                  : null,
        })
        .onConflictDoNothing()
        .returning({ id: columns.id });
      if (inserted) {
        columnIds.set(column.key, inserted.id);
        continue;
      }
      const byName = existingColumns.find((c) => c.name === column.name);
      if (byName) {
        columnIds.set(column.key, byName.id);
        continue;
      }
      const [fallback] = await tx
        .insert(columns)
        .values({ boardId, name: column.name, order: (index + 1) * 1024 })
        .returning({ id: columns.id });
      if (fallback) columnIds.set(column.key, fallback.id);
    }

    // Cards: existing canonical cards get fresh due dates and return
    // to their canonical column/order (Phase 3f: an automation may
    // have moved one; the demo restarts pristine), while visitor
    // edits to titles/descriptions and all visitor cards are kept.
    // Missing canonical cards are restored in full.
    const existingCards = await tx
      .select({ id: cards.id })
      .from(cards)
      .innerJoin(columns, eq(columns.id, cards.columnId))
      .where(eq(columns.boardId, boardId));
    const existingCardIds = new Set(existingCards.map((c) => c.id));
    // Canonical position within each column, so a restored card lands back
    // in its original slot instead of colliding with the first card.
    const canonicalPosition = new Map<string, number>();
    const seenByColumn = new Map<DemoColumnKey, number>();
    for (const demoCard of DEMO_CARDS) {
      const position = (seenByColumn.get(demoCard.column) ?? 0) + 1;
      seenByColumn.set(demoCard.column, position);
      canonicalPosition.set(demoCard.id, position);
    }

    for (const demoCard of DEMO_CARDS) {
      const dueDate = demoDueDate(now, demoCard.dueOffsetDays);
      const startDate = dueDate
        ? new Date(dueDate.getTime() - 2 * 86_400_000)
        : null;
      const priority = demoCard.labels.includes("Urgent")
        ? ("urgent" as const)
        : demoCard.labels.includes("Bug") ||
            demoCard.labels.includes("Security")
          ? ("high" as const)
          : demoCard.column === "in-progress"
            ? ("medium" as const)
            : ("low" as const);
      if (existingCardIds.has(demoCard.id)) {
        const canonicalColumnId = columnIds.get(demoCard.column);
        await tx
          .update(cards)
          .set({
            dueDate,
            startDate,
            priority,
            ...(canonicalColumnId
              ? {
                  columnId: canonicalColumnId,
                  order: (canonicalPosition.get(demoCard.id) ?? 1) * 1024,
                  archivedAt: null,
                  archivedBy: null,
                }
              : {}),
            version: sql`${cards.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(cards.id, demoCard.id));
        continue;
      }
      const columnId = columnIds.get(demoCard.column);
      if (!columnId) continue;
      const position = canonicalPosition.get(demoCard.id) ?? 1;
      const assigneeId =
        demoCard.assignee === "demo"
          ? demoUser.id
          : demoCard.assignee
            ? (teamIds.get(demoCard.assignee) ?? null)
            : null;
      const [inserted] = await tx
        .insert(cards)
        .values({
          id: demoCard.id,
          columnId,
          title: demoCard.title,
          description: demoCard.description ?? null,
          order: position * 1024,
          assigneeId,
          dueDate,
          startDate,
          priority,
        })
        .onConflictDoNothing()
        .returning({ id: cards.id });
      if (!inserted) continue; // Stable id lives on another board: skip it.
      const links = demoCard.labels.flatMap((name) => {
        const labelId = labelIds.get(name);
        return labelId ? [{ cardId: inserted.id, labelId }] : [];
      });
      if (links.length)
        await tx.insert(cardLabels).values(links).onConflictDoNothing();
    }

    // Canonical trash (Phase 3d): see DEMO_ARCHIVED_CARDS for the
    // refresh criterion. Only canonical ids on this board are ever
    // written; visitor-archived rows are untouched, and a canonical
    // row with a permanent-deletion activity entry stays deleted.
    const resolveSeedUser = (key: string) =>
      key === "demo" ? demoUser.id : (teamIds.get(key) ?? null);
    const permanentlyDeleted = async (
      entityType: "card" | "column",
      entityId: string,
    ) => {
      const [entry] = await tx
        .select({ id: boardActivity.id })
        .from(boardActivity)
        .where(
          and(
            eq(boardActivity.boardId, boardId),
            eq(boardActivity.entityType, entityType),
            eq(boardActivity.entityId, entityId),
            eq(boardActivity.action, `${entityType}.deleted`),
          ),
        )
        .limit(1);
      return Boolean(entry);
    };
    const archivedColumnAt = new Date(
      now.getTime() - DEMO_ARCHIVED_COLUMN.archivedMinutesAgo * 60_000,
    );
    let archivedColumnId: string | null = null;
    {
      const [existing] = await tx
        .select({ id: columns.id, boardId: columns.boardId })
        .from(columns)
        .where(eq(columns.id, DEMO_ARCHIVED_COLUMN.id))
        .limit(1);
      if (existing && existing.boardId === boardId) {
        archivedColumnId = existing.id;
        await tx
          .update(columns)
          .set({
            archivedAt: archivedColumnAt,
            archivedBy: resolveSeedUser(DEMO_ARCHIVED_COLUMN.archivedBy),
          })
          .where(eq(columns.id, existing.id));
      } else if (
        !existing &&
        !(await permanentlyDeleted("column", DEMO_ARCHIVED_COLUMN.id))
      ) {
        const [inserted] = await tx
          .insert(columns)
          .values({
            id: DEMO_ARCHIVED_COLUMN.id,
            boardId,
            name: DEMO_ARCHIVED_COLUMN.name,
            // Parked before Backlog: restoring the column brings it
            // back at the head of the board, where last sprint sat.
            order: 512,
            archivedAt: archivedColumnAt,
            archivedBy: resolveSeedUser(DEMO_ARCHIVED_COLUMN.archivedBy),
          })
          .onConflictDoNothing()
          .returning({ id: columns.id });
        archivedColumnId = inserted?.id ?? null;
      }
    }
    const archivedPosition = new Map<string, number>();
    {
      const seen = new Map<string, number>();
      for (const entry of DEMO_ARCHIVED_CARDS) {
        const position = (seen.get(entry.column) ?? 0) + 1;
        seen.set(entry.column, position);
        archivedPosition.set(entry.id, position);
      }
    }
    for (const entry of DEMO_ARCHIVED_CARDS) {
      const columnId =
        entry.column === "archived-column"
          ? archivedColumnId
          : (columnIds.get(entry.column) ?? null);
      if (!columnId) continue;
      const archivedAt =
        entry.archivedMinutesAgo === null
          ? null
          : new Date(now.getTime() - entry.archivedMinutesAgo * 60_000);
      const archivedBy = entry.archivedBy
        ? resolveSeedUser(entry.archivedBy)
        : null;
      const [existing] = await tx
        .select({ id: cards.id, columnId: cards.columnId })
        .from(cards)
        .innerJoin(columns, eq(columns.id, cards.columnId))
        .where(and(eq(cards.id, entry.id), eq(columns.boardId, boardId)))
        .limit(1);
      if (existing) {
        // Canonical archived state wins; visitor title edits and a
        // visitor move to another column are preserved.
        await tx
          .update(cards)
          .set({ archivedAt, archivedBy, updatedAt: new Date() })
          .where(eq(cards.id, entry.id));
        continue;
      }
      if (await permanentlyDeleted("card", entry.id)) continue;
      const [inserted] = await tx
        .insert(cards)
        .values({
          id: entry.id,
          columnId,
          title: entry.title,
          description: entry.description,
          // Standalone archived cards park after the active tail of
          // their column so a restore lands at the end, not on top
          // of live work; Sprint 23 cards keep their own sequence.
          order:
            entry.column === "archived-column"
              ? (archivedPosition.get(entry.id) ?? 1) * 1024
              : 100_000 + (archivedPosition.get(entry.id) ?? 1) * 1024,
          assigneeId: entry.assignee ? resolveSeedUser(entry.assignee) : null,
          dueDate: null,
          archivedAt,
          archivedBy,
        })
        .onConflictDoNothing()
        .returning({ id: cards.id });
      if (!inserted) continue;
      const links = entry.labels.flatMap((name) => {
        const labelId = labelIds.get(name);
        return labelId ? [{ cardId: inserted.id, labelId }] : [];
      });
      if (links.length)
        await tx.insert(cardLabels).values(links).onConflictDoNothing();
    }
    // One canonical comment + checklist on the retired-endpoint card,
    // so the trash shows preserved conversation/progress and the
    // permanent-delete confirmation has real counts to name.
    {
      const retired = DEMO_ARCHIVED_CARDS[0];
      const authorId = resolveSeedUser("sofia");
      const [cardRow] = retired
        ? await tx
            .select({ id: cards.id })
            .from(cards)
            .innerJoin(columns, eq(columns.id, cards.columnId))
            .where(and(eq(cards.id, retired.id), eq(columns.boardId, boardId)))
            .limit(1)
        : [];
      if (retired && authorId && cardRow) {
        const createdAt = new Date(now.getTime() - 60 * 24 * 2 * 60_000);
        await tx
          .insert(cardComments)
          .values({
            id: stableId(1301),
            cardId: retired.id,
            boardId,
            authorId,
            body: "Traffic has been zero for two sprints. Archiving this instead of deleting it, so the reasoning stays in the trash if anyone asks.",
            createdAt,
            updatedAt: createdAt,
          })
          .onConflictDoUpdate({
            target: cardComments.id,
            set: { createdAt, updatedAt: createdAt },
          });
        const items = [
          "Confirm zero traffic for two sprints",
          "Remove the v1 route and its tests",
        ];
        for (const [index, title] of items.entries())
          await tx
            .insert(checklistItems)
            .values({
              id: stableId(1311 + index),
              cardId: retired.id,
              boardId,
              title,
              done: true,
              doneBy: authorId,
              doneAt: createdAt,
              order: (index + 1) * 1024,
              createdAt,
              updatedAt: createdAt,
            })
            .onConflictDoUpdate({
              target: checklistItems.id,
              set: { done: true, doneBy: authorId, doneAt: createdAt },
            });
      }
    }
    // Canonical archive activity, refreshed like the rest of the
    // story. Skipped when the row was permanently deleted: the
    // deletion entry is the end of that story.
    {
      const archiveActivity: Array<{
        id: string;
        actor: string;
        entityType: "card" | "column";
        entityId: string;
        action: string;
        metadata: Record<string, string | number | boolean | null>;
        minutesAgo: number;
      }> = [
        {
          id: stableId(1201),
          actor: "demo",
          entityType: "column",
          entityId: DEMO_ARCHIVED_COLUMN.id,
          action: "column.archived",
          metadata: { name: DEMO_ARCHIVED_COLUMN.name, cardCount: 2 },
          minutesAgo: DEMO_ARCHIVED_COLUMN.archivedMinutesAgo,
        },
        {
          id: stableId(1202),
          actor: "maya",
          entityType: "card",
          entityId: DEMO_ARCHIVED_CARDS[0]?.id as string,
          action: "card.archived",
          metadata: {
            title: DEMO_ARCHIVED_CARDS[0]?.title as string,
            columnName: "Done",
          },
          minutesAgo: 60 * 24 * 2,
        },
        {
          id: stableId(1203),
          actor: "maya",
          entityType: "card",
          entityId: DEMO_ARCHIVED_CARDS[1]?.id as string,
          action: "card.archived",
          metadata: {
            title: DEMO_ARCHIVED_CARDS[1]?.title as string,
            columnName: "Backlog",
          },
          minutesAgo: 60 * 30,
        },
      ];
      for (const entry of archiveActivity) {
        const actorId = resolveSeedUser(entry.actor);
        if (!actorId) continue;
        if (
          await permanentlyDeleted(
            entry.entityType as "card" | "column",
            entry.entityId,
          )
        )
          continue;
        const values = {
          id: entry.id,
          boardId,
          actorId,
          actorName:
            entry.actor === "demo"
              ? "Flowboard Demo"
              : (DEMO_TEAM.find((member) => member.key === entry.actor)
                  ?.displayName ?? null),
          entityType: entry.entityType,
          entityId: entry.entityId,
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
    }

    // Canonical comments: upsert the sprint conversation with fresh
    // relative timestamps, exactly like canonical activity. Only rows
    // with canonical ids on this board (and card) are ever updated, so
    // visitor comments always survive and a canonical id squatted on
    // another board is left completely alone — mentions included.
    const resolveDemoUser = (key: string) =>
      key === "demo" ? demoUser.id : (teamIds.get(key) ?? null);
    const demoDisplayName = (key: string) =>
      key === "demo"
        ? "Flowboard Demo"
        : (DEMO_TEAM.find((member) => member.key === key)?.displayName ?? null);
    for (const [index, entry] of DEMO_COMMENTS.entries()) {
      const card = DEMO_CARDS[entry.cardIndex];
      const authorId = resolveDemoUser(entry.author);
      if (!card || !authorId) continue;
      const [cardRow] = await tx
        .select({ id: cards.id })
        .from(cards)
        .innerJoin(columns, eq(columns.id, cards.columnId))
        .where(and(eq(cards.id, card.id), eq(columns.boardId, boardId)))
        .limit(1);
      if (!cardRow) continue;
      const createdAt = new Date(now.getTime() - entry.minutesAgo * 60_000);
      const editedAt = entry.editedMinutesAgo
        ? new Date(now.getTime() - entry.editedMinutesAgo * 60_000)
        : null;
      const values = {
        id: entry.id,
        cardId: card.id,
        boardId,
        authorId,
        body: entry.body,
        createdAt,
        updatedAt: editedAt ?? createdAt,
        editedAt,
      };
      const [inserted] = await tx
        .insert(cardComments)
        .values(values)
        .onConflictDoNothing()
        .returning({ id: cardComments.id });
      if (!inserted) {
        const [updated] = await tx
          .update(cardComments)
          .set({
            authorId: values.authorId,
            body: values.body,
            createdAt: values.createdAt,
            updatedAt: values.updatedAt,
            editedAt: values.editedAt,
          })
          .where(
            and(
              eq(cardComments.id, entry.id),
              eq(cardComments.boardId, boardId),
              eq(cardComments.cardId, card.id),
            ),
          )
          .returning({ id: cardComments.id });
        if (!updated) continue;
      }
      const mentionIds = entry.mentions.flatMap((key) => {
        const id = resolveDemoUser(key);
        return id ? [id] : [];
      });
      await tx
        .delete(commentMentions)
        .where(eq(commentMentions.commentId, entry.id));
      if (mentionIds.length)
        await tx
          .insert(commentMentions)
          .values(mentionIds.map((userId) => ({ commentId: entry.id, userId })))
          .onConflictDoNothing();
      // The matching activity entry, so the panel and the card
      // history tell the same story as the conversation.
      const activityValues = {
        id: stableId(801 + index),
        boardId,
        actorId: authorId,
        actorName: demoDisplayName(entry.author),
        entityType: "comment",
        entityId: entry.id,
        action: "comment.created",
        metadata: {
          title: card.title,
          cardId: card.id,
          commentId: entry.id,
          mentionedNames: entry.mentions.flatMap((key) => {
            const name = demoDisplayName(key);
            return name ? [name] : [];
          }),
        },
        seq: null,
        createdAt,
      };
      const [activityInserted] = await tx
        .insert(boardActivity)
        .values(activityValues)
        .onConflictDoNothing()
        .returning({ id: boardActivity.id });
      if (!activityInserted)
        await tx
          .update(boardActivity)
          .set({
            actorId: activityValues.actorId,
            actorName: activityValues.actorName,
            entityType: activityValues.entityType,
            entityId: activityValues.entityId,
            action: activityValues.action,
            metadata: activityValues.metadata,
            createdAt: activityValues.createdAt,
          })
          .where(
            and(
              eq(boardActivity.id, activityValues.id),
              eq(boardActivity.boardId, boardId),
            ),
          );
    }

    // Canonical checklist items: upsert the acceptance lists with
    // fresh relative completion times, exactly like canonical
    // comments. Only rows with canonical ids on this board (and
    // card) are ever updated, so visitor items always survive and a
    // canonical id squatted on another board is left alone. The
    // version only bumps when canonical content actually changed, so
    // a routine reseed does not 409 an open dialog.
    const checklistPosition = new Map<string, number>();
    const seenChecklistByCard = new Map<number, number>();
    for (const entry of DEMO_CHECKLIST) {
      const position = (seenChecklistByCard.get(entry.cardIndex) ?? 0) + 1;
      seenChecklistByCard.set(entry.cardIndex, position);
      checklistPosition.set(entry.id, position);
    }
    for (const entry of DEMO_CHECKLIST) {
      const card = DEMO_CARDS[entry.cardIndex];
      if (!card) continue;
      const [cardRow] = await tx
        .select({ id: cards.id })
        .from(cards)
        .innerJoin(columns, eq(columns.id, cards.columnId))
        .where(and(eq(cards.id, card.id), eq(columns.boardId, boardId)))
        .limit(1);
      if (!cardRow) continue;
      const doneBy = entry.doneBy ? resolveDemoUser(entry.doneBy) : null;
      const doneAt =
        entry.done && entry.doneMinutesAgo !== null
          ? new Date(now.getTime() - entry.doneMinutesAgo * 60_000)
          : null;
      const order = (checklistPosition.get(entry.id) ?? 1) * 1024;
      const values = {
        id: entry.id,
        cardId: card.id,
        boardId,
        title: entry.title,
        done: entry.done,
        doneBy,
        doneAt,
        order,
        createdAt: new Date(now.getTime() - 60 * 24 * 3 * 60_000),
        updatedAt: doneAt ?? now,
      };
      const [inserted] = await tx
        .insert(checklistItems)
        .values(values)
        .onConflictDoNothing()
        .returning({ id: checklistItems.id });
      if (!inserted) {
        const [existing] = await tx
          .select()
          .from(checklistItems)
          .where(
            and(
              eq(checklistItems.id, entry.id),
              eq(checklistItems.boardId, boardId),
              eq(checklistItems.cardId, card.id),
            ),
          )
          .limit(1);
        if (!existing) continue;
        const changed =
          existing.title !== values.title ||
          existing.done !== values.done ||
          existing.doneBy !== values.doneBy ||
          existing.order !== values.order;
        await tx
          .update(checklistItems)
          .set({
            title: values.title,
            done: values.done,
            doneBy: values.doneBy,
            doneAt: values.doneAt,
            order: values.order,
            updatedAt: values.updatedAt,
            ...(changed ? { version: sql`${checklistItems.version} + 1` } : {}),
          })
          .where(eq(checklistItems.id, entry.id));
      }
    }

    // A few canonical checklist completions in the activity log, so
    // the panel and card histories match the ticked items above.
    const demoChecklistActivity = [
      { itemIndex: 7, actor: "ana", done: 2, total: 3 },
      { itemIndex: 10, actor: "sofia", done: 2, total: 3 },
      { itemIndex: 13, actor: "ana", done: 2, total: 3 },
      { itemIndex: 18, actor: "demo", done: 4, total: 4 },
    ];
    for (const [index, entry] of demoChecklistActivity.entries()) {
      const item = DEMO_CHECKLIST[entry.itemIndex];
      const card = item ? DEMO_CARDS[item.cardIndex] : undefined;
      const actorId = resolveDemoUser(entry.actor);
      if (!item || !card || !actorId || item.doneMinutesAgo === null) continue;
      const activityValues = {
        id: stableId(1001 + index),
        boardId,
        actorId,
        actorName: demoDisplayName(entry.actor),
        entityType: "checklist",
        entityId: item.id,
        action: "checklist.completed",
        metadata: {
          title: card.title,
          cardId: card.id,
          itemId: item.id,
          itemTitle: item.title,
          previousItemTitle: null,
          checklistDone: entry.done,
          checklistTotal: entry.total,
        },
        seq: null,
        createdAt: new Date(now.getTime() - item.doneMinutesAgo * 60_000),
      };
      const [activityInserted] = await tx
        .insert(boardActivity)
        .values(activityValues)
        .onConflictDoNothing()
        .returning({ id: boardActivity.id });
      if (!activityInserted)
        await tx
          .update(boardActivity)
          .set({
            actorId: activityValues.actorId,
            actorName: activityValues.actorName,
            entityType: activityValues.entityType,
            entityId: activityValues.entityId,
            action: activityValues.action,
            metadata: activityValues.metadata,
            createdAt: activityValues.createdAt,
          })
          .where(
            and(
              eq(boardActivity.id, activityValues.id),
              eq(boardActivity.boardId, boardId),
            ),
          );
    }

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
        entry.actor === "demo"
          ? demoUser.id
          : (teamIds.get(entry.actor) ?? null);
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
        createdBy: demoUser.id,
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

    // The seed rewrites canonical rows outside the event stream; bump
    // the board sequence so connected clients detect the change as a
    // gap/hello mismatch and resync instead of keeping stale dates.
    await allocateBoardSeq(tx, boardId);

    // Report what is actually in the database, not the dataset constants:
    // rows skipped over stable-id conflicts must not inflate the log.
    // Sequential: a transaction is one connection, and parallel
    // queries on it are deprecated by pg.
    const countRows = async (rows: Promise<Array<{ id: string }>>) =>
      (await rows).length;
    const columnCount = await countRows(
      tx
        .select({ id: columns.id })
        .from(columns)
        .where(
          and(eq(columns.boardId, boardId), sql`${columns.archivedAt} is null`),
        ),
    );
    const cardCount = await countRows(
      tx
        .select({ id: cards.id })
        .from(cards)
        .innerJoin(columns, eq(columns.id, cards.columnId))
        .where(
          and(
            eq(columns.boardId, boardId),
            sql`${columns.archivedAt} is null`,
            sql`${cards.archivedAt} is null`,
          ),
        ),
    );
    const archivedColumnCount = await countRows(
      tx
        .select({ id: columns.id })
        .from(columns)
        .where(
          and(
            eq(columns.boardId, boardId),
            sql`${columns.archivedAt} is not null`,
          ),
        ),
    );
    const archivedCardCount = await countRows(
      tx
        .select({ id: cards.id })
        .from(cards)
        .innerJoin(columns, eq(columns.id, cards.columnId))
        .where(
          and(
            eq(columns.boardId, boardId),
            sql`(${cards.archivedAt} is not null or ${columns.archivedAt} is not null)`,
          ),
        ),
    );
    const commentCount = await countRows(
      tx
        .select({ id: cardComments.id })
        .from(cardComments)
        .where(eq(cardComments.boardId, boardId)),
    );
    const checklistCount = await countRows(
      tx
        .select({ id: checklistItems.id })
        .from(checklistItems)
        .where(eq(checklistItems.boardId, boardId)),
    );
    const labelCount = await countRows(
      tx
        .select({ id: boardLabels.id })
        .from(boardLabels)
        .where(eq(boardLabels.boardId, boardId)),
    );
    const automationCount = await countRows(
      tx
        .select({ id: boardAutomations.id })
        .from(boardAutomations)
        .where(eq(boardAutomations.boardId, boardId)),
    );
    const memberCount = await countRows(
      tx
        .select({ id: memberships.userId })
        .from(memberships)
        .where(eq(memberships.boardId, boardId)),
    );
    return {
      boardId,
      initialized: !alreadyInitialized,
      columns: columnCount,
      cards: cardCount,
      comments: commentCount,
      checklistItems: checklistCount,
      archivedCards: archivedCardCount,
      archivedColumns: archivedColumnCount,
      automations: automationCount,
      labels: labelCount,
      members: memberCount,
    };
  });
}
