import { stableId } from "./identity.js";
import type { DemoColumnKey } from "./board.js";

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
