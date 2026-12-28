import type { ActivityEntry } from "../contracts/board.js";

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
        lead: "permanently deleted card",
        subject: title,
        detail: text(entry, "columnName")
          ? `from ${text(entry, "columnName")}`
          : null,
      };
    case "card.archived":
      return {
        actor,
        lead: "archived card",
        subject: title,
        detail: text(entry, "columnName")
          ? `from ${text(entry, "columnName")}`
          : null,
      };
    case "card.restored":
      return {
        actor,
        lead: "restored card",
        subject: title,
        detail: text(entry, "columnName")
          ? `to ${text(entry, "columnName")}`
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
      return {
        actor,
        lead: "permanently deleted column",
        subject: name,
        detail: null,
      };
    case "column.archived": {
      const count = entry.metadata.cardCount;
      return {
        actor,
        lead: "archived column",
        subject: name,
        detail:
          typeof count === "number" && count > 0
            ? `with ${count} card${count === 1 ? "" : "s"}`
            : null,
      };
    }
    case "column.restored": {
      const count = entry.metadata.cardCount;
      return {
        actor,
        lead: "restored column",
        subject: name,
        detail:
          typeof count === "number" && count > 0
            ? `with ${count} card${count === 1 ? "" : "s"}`
            : null,
      };
    }
    case "board.created": {
      const template = text(entry, "templateName");
      return {
        actor,
        lead: "created the board",
        subject: name,
        detail: template ? `from the ${template} template` : null,
      };
    }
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
    case "checklist.created":
      return {
        actor,
        lead: "added checklist item",
        subject: text(entry, "itemTitle"),
        detail: title ? `to ${title}` : null,
      };
    case "checklist.completed":
    case "checklist.reopened": {
      const done = entry.metadata.checklistDone;
      const total = entry.metadata.checklistTotal;
      const progress =
        typeof done === "number" && typeof total === "number" && total > 0
          ? `${done}/${total}`
          : null;
      return {
        actor,
        lead:
          entry.action === "checklist.completed"
            ? "completed checklist item"
            : "reopened checklist item",
        subject: text(entry, "itemTitle"),
        detail:
          [title ? `on ${title}` : null, progress]
            .filter(Boolean)
            .join(" \u00b7 ") || null,
      };
    }
    case "checklist.updated": {
      const previous = text(entry, "previousItemTitle");
      const itemTitle = text(entry, "itemTitle");
      return {
        actor,
        lead: "renamed checklist item",
        subject: previous ?? itemTitle,
        detail:
          previous && itemTitle && previous !== itemTitle
            ? `to ${itemTitle}`
            : title
              ? `on ${title}`
              : null,
      };
    }
    case "checklist.deleted":
      return {
        actor,
        lead: "removed checklist item",
        subject: text(entry, "itemTitle"),
        detail: title ? `from ${title}` : null,
      };
    case "automation.created":
    case "automation.updated":
    case "automation.deleted":
      return {
        actor,
        lead:
          entry.action === "automation.created"
            ? "created automation rule"
            : entry.action === "automation.updated"
              ? "edited automation rule"
              : "deleted automation rule",
        subject: text(entry, "rule"),
        detail: null,
      };
    case "automation.disabled":
      return {
        actor: "Automation",
        lead: "switched off rule",
        subject: text(entry, "rule"),
        detail: text(entry, "reason"),
      };
    case "automation.moved":
    case "automation.assigned":
    case "automation.labeled":
    case "automation.archived": {
      // The rule is the actor here; the person who triggered it is
      // named in the detail so the entry is never silent magic.
      const verb =
        entry.action === "automation.moved"
          ? "moved card"
          : entry.action === "automation.assigned"
            ? "assigned card"
            : entry.action === "automation.labeled"
              ? "labelled card"
              : "archived card";
      const parts = [
        text(entry, "detail"),
        text(entry, "rule") ? `rule: ${text(entry, "rule")}` : null,
        entry.actorName ? `triggered by ${entry.actorName}` : null,
      ].filter(Boolean);
      return {
        actor: "Automation",
        lead: verb,
        subject: title,
        detail: parts.join(" \u00b7 ") || null,
      };
    }
    case "attachment.created":
      return {
        actor,
        lead: "attached file",
        subject: text(entry, "name"),
        detail: title ? `to ${title}` : null,
      };
    case "attachment.deleted":
      return {
        actor,
        lead: "removed attachment",
        subject: text(entry, "name"),
        detail: title ? `from ${title}` : null,
      };
    case "dependency.created":
      return {
        actor,
        lead: "marked card as blocked by",
        subject: text(entry, "dependsOnTitle"),
        detail: title,
      };
    case "dependency.deleted":
      return {
        actor,
        lead: "removed a blocker from card",
        subject: title,
        detail: text(entry, "dependsOnTitle"),
      };
    case "custom_field.created":
    case "custom_field.updated":
    case "custom_field.deleted":
      return {
        actor,
        lead:
          entry.action === "custom_field.created"
            ? "created custom field"
            : entry.action === "custom_field.updated"
              ? "updated custom field"
              : "deleted custom field",
        subject: text(entry, "name"),
        detail: title,
      };
    case "member.joined":
      return {
        actor: text(entry, "memberName") ?? actor,
        lead: "joined the board",
        subject: null,
        detail: text(entry, "role") ? `as ${text(entry, "role")}` : null,
      };
    case "member.role_changed": {
      const from = text(entry, "previousRole");
      const to = text(entry, "role");
      return {
        actor,
        lead: "changed the role of",
        subject: text(entry, "memberName"),
        detail: from && to ? `from ${from} to ${to}` : to ? `to ${to}` : null,
      };
    }
    case "member.removed":
      return {
        actor,
        lead: "removed",
        subject: text(entry, "memberName"),
        detail: "from the board",
      };
    case "member.left":
      return {
        actor: text(entry, "memberName") ?? actor,
        lead: "left the board",
        subject: null,
        detail: null,
      };
    case "invitation.revoked":
      // No invitee email in metadata on purpose: activity is readable
      // by every member, pending invitations are owner-only.
      return {
        actor,
        lead: "revoked an invitation",
        subject: null,
        detail: text(entry, "role")
          ? `for ${text(entry, "role") === "editor" ? "an" : "a"} ${text(entry, "role")} invitation`
          : null,
      };
    case "ownership.requested":
      return {
        actor,
        lead: "offered ownership to",
        subject: text(entry, "toName"),
        detail: null,
      };
    case "ownership.transferred":
      return {
        actor,
        lead: "transferred ownership to",
        subject: text(entry, "toName"),
        detail: null,
      };
    case "ownership.cancelled":
      return {
        actor,
        lead: "cancelled an ownership transfer",
        subject: null,
        detail: null,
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
