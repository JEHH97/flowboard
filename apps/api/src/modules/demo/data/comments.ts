import { stableId } from "./identity.js";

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
