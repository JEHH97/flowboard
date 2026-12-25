import type { ActivityEntry } from "../schemas.js";

export interface ActivityDescription {
  actor: string;
  /** Natural-language verb phrase, e.g. "moved card". */
  lead: string;
  /** Quoted subject (card title, column name…), when there is one. */
  subject: string | null;
  /** Trailing context, e.g. "from Ready to In progress". */
  detail: string | null;
}

function text(entry: ActivityEntry, key: string): string | null {
  const value = entry.metadata[key];
  return typeof value === "string" && value ? value : null;
}

const FIELD_LABELS: Record<string, string> = {
  title: "title",
  description: "description",
  assignee: "assignee",
  dueDate: "due date",
  labels: "labels",
};

/**
 * Renders an activity entry as natural language from the metadata
 * snapshot taken at mutation time, so entries stay readable after the
 * card/column/label they describe is renamed or deleted.
 */
export function describeActivity(entry: ActivityEntry): ActivityDescription {
  const actor = entry.actorName ?? "Someone";
  const title = text(entry, "title");
  const name = text(entry, "name");
  switch (entry.action) {
    case "card.created":
      return {
        actor,
        lead: "created card",
        subject: title,
        detail: text(entry, "columnName")
          ? `in ${text(entry, "columnName")}`
          : null,
      };
    case "card.updated": {
      const changed = entry.metadata.changedFields;
      const fields = Array.isArray(changed)
        ? changed.map((field) => FIELD_LABELS[field] ?? field).filter(Boolean)
        : [];
      const assignee = text(entry, "assigneeName");
      return {
        actor,
        lead: "edited card",
        subject: title,
        detail: fields.length
          ? `${fields.join(", ")}${assignee ? ` · assigned to ${assignee}` : ""}`
          : assignee
            ? `assigned to ${assignee}`
            : null,
      };
    }
    case "card.moved": {
      const from = text(entry, "fromColumnName");
      const to = text(entry, "toColumnName");
      return {
        actor,
        lead: "moved card",
        subject: title,
        detail:
          from && to && from !== to
            ? `from ${from} to ${to}`
            : to
              ? `within ${to}`
              : null,
      };
    }
    case "card.deleted":
      return {
        actor,
        lead: "deleted card",
        subject: title,
        detail: text(entry, "columnName")
          ? `from ${text(entry, "columnName")}`
          : null,
      };
    case "column.created":
      return { actor, lead: "added column", subject: name, detail: null };
    case "column.updated": {
      const previous = text(entry, "previousName");
      return {
        actor,
        lead: "renamed column",
        subject: previous ?? name,
        detail: previous && name && previous !== name ? `to ${name}` : null,
      };
    }
    case "column.moved":
      return { actor, lead: "moved column", subject: name, detail: null };
    case "column.deleted":
      return { actor, lead: "deleted column", subject: name, detail: null };
    case "board.updated": {
      const previous = text(entry, "previousName");
      return {
        actor,
        lead: "renamed the board",
        subject: previous,
        detail: name ? `to ${name}` : null,
      };
    }
    case "label.created":
      return { actor, lead: "created label", subject: name, detail: null };
    case "label.deleted":
      return { actor, lead: "deleted label", subject: name, detail: null };
    case "comment.created":
      return {
        actor,
        lead: "commented on card",
        subject: title,
        detail: null,
      };
    case "comment.updated":
      return {
        actor,
        lead: "edited a comment on card",
        subject: title,
        detail: null,
      };
    case "comment.deleted":
      return {
        actor,
        lead: "deleted a comment on card",
        subject: title,
        detail: null,
      };
    case "member.joined":
      return {
        actor: text(entry, "memberName") ?? actor,
        lead: "joined the board",
        subject: null,
        detail: text(entry, "role") ? `as ${text(entry, "role")}` : null,
      };
  }
}

/** Compact relative time for the activity timeline ("5m ago"). */
export function formatRelativeTime(
  iso: string,
  now: Date = new Date(),
): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const seconds = Math.floor((now.getTime() - then) / 1000);
  if (seconds < 45) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${Math.max(1, minutes)}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(then).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(new Date(then).getFullYear() === now.getFullYear()
      ? {}
      : { year: "numeric" }),
  });
}
