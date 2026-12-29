export type Card = {
  id: string;
  columnId?: string;
  title: string;
  description?: string | null;
  order: number;
  version: number;
  labels: string[];
  dueDate?: string | null;
  startDate?: string | null;
  priority?: "none" | "low" | "medium" | "high" | "urgent";
  assigneeId?: string | null;
  commentCount?: number;
  attachmentCount?: number;
  blockedByCount?: number;
  openBlockerCount?: number;
  customValues?: Record<string, string | number>;
  checklistDone?: number;
  checklistTotal?: number;
  archivedAt?: string | null;
};

export type Column = {
  id: string;
  name: string;
  order: number;
  version: number;
  wipLimit?: number | null;
  totalCards?: number;
  hasMoreCards?: boolean;
  archivedAt?: string | null;
  cards: Card[];
};

export type CustomField = {
  id: string;
  boardId: string;
  name: string;
  type: "text" | "number" | "select" | "date";
  options: string[];
  position: number;
};
export type Board = {
  id: string;
  name: string;
  role: string;
  customFields?: CustomField[];
  /** Board event sequence at snapshot time (Phase 2 resync). */
  realtimeSeq?: number;
  columns: Column[];
};

export type BoardSummary = { id: string; name: string };

export type User = {
  id: string;
  email: string;
  displayName: string;
  /** Shared public demo account: account/settings are read-only. */
  isDemo?: boolean;
  emailVerified?: boolean;
  authEmailEnabled?: boolean;
};

export type Viewer = { userId: string; displayName: string };

export type BoardMember = {
  id: string;
  email: string;
  displayName: string;
  role: string;
  /** Presence at panel-read time; the live stream keeps it fresh. */
  online?: boolean;
};

export type PendingInvitation = {
  id: string;
  email: string;
  role: "editor" | "viewer";
  expiresAt: string;
};

/** GET /boards/:id/members — invitations are owner-only ([] else). */
export type MembersPanelData = {
  members: BoardMember[];
  invitations: PendingInvitation[];
};

export type BoardLabel = { id: string; name: string; color: string };

export type Toast = {
  id: number;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
};

export type Filters = {
  query: string;
  label: string;
  assignee: string;
  priority: string;
  overdueOnly: boolean;
  customField?: string;
  customValue?: string;
};
