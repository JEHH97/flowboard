import { stableId } from "./identity.js";
import type { DemoColumnKey } from "./board.js";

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
