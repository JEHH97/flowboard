import { stableId } from "./identity.js";
import type { DemoColumnKey } from "./board.js";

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
