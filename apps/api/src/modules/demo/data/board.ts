import { stableId } from "./identity.js";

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
