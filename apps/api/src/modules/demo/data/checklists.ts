import { stableId } from "./identity.js";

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
