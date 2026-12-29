import type { ActivityEntry } from "../contracts/board.js";

export interface ActivityDescription {
  actor: string;
  /** Natural-language verb phrase, e.g. L("moved card", "movió la tarjeta"). */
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

export type ActivityLocale = "en" | "es";

const FIELD_LABELS: Record<ActivityLocale, Record<string, string>> = {
  en: {
    title: "title",
    description: "description",
    assignee: "assignee",
    dueDate: "due date",
    labels: "labels",
  },
  es: {
    title: "título",
    description: "descripción",
    assignee: "asignado",
    dueDate: "fecha de vencimiento",
    labels: "etiquetas",
  },
};

/**
 * Renders an activity entry as natural language from the metadata
 * snapshot taken at mutation time, so entries stay readable after the
 * card/column/label they describe is renamed or deleted.
 */
export function describeActivity(
  entry: ActivityEntry,
  locale: ActivityLocale = "en",
): ActivityDescription {
  const es = locale === "es";
  const L = (en: string, spanish: string) => (es ? spanish : en);
  const actor = entry.actorName ?? L("Someone", "Alguien");
  const title = text(entry, "title");
  const name = text(entry, "name");
  switch (entry.action) {
    case "card.created":
      return {
        actor,
        lead: L("created card", "creó la tarjeta"),
        subject: title,
        detail: text(entry, "columnName")
          ? L(
              `in ${text(entry, "columnName")}`,
              `en ${text(entry, "columnName")}`,
            )
          : null,
      };
    case "card.updated": {
      const changed = entry.metadata.changedFields;
      const fields = Array.isArray(changed)
        ? changed
            .map((field) => FIELD_LABELS[locale][field] ?? field)
            .filter(Boolean)
        : [];
      const assignee = text(entry, "assigneeName");
      return {
        actor,
        lead: L("edited card", "editó la tarjeta"),
        subject: title,
        detail: fields.length
          ? `${fields.join(", ")}${assignee ? L(` · assigned to ${assignee}`, ` · asignada a ${assignee}`) : ""}`
          : assignee
            ? L(`assigned to ${assignee}`, `asignada a ${assignee}`)
            : null,
      };
    }
    case "card.moved": {
      const from = text(entry, "fromColumnName");
      const to = text(entry, "toColumnName");
      return {
        actor,
        lead: L("moved card", "movió la tarjeta"),
        subject: title,
        detail:
          from && to && from !== to
            ? L(
                L(`from ${from} to ${to}`, `de ${from} a ${to}`),
                `de ${from} a ${to}`,
              )
            : to
              ? L(`within ${to}`, `dentro de ${to}`)
              : null,
      };
    }
    case "card.deleted":
      return {
        actor,
        lead: L("permanently deleted card", "eliminó la tarjeta para siempre"),
        subject: title,
        detail: text(entry, "columnName")
          ? L(
              `from ${text(entry, "columnName")}`,
              `de ${text(entry, "columnName")}`,
            )
          : null,
      };
    case "card.archived":
      return {
        actor,
        lead: L("archived card", "archivó la tarjeta"),
        subject: title,
        detail: text(entry, "columnName")
          ? L(
              `from ${text(entry, "columnName")}`,
              `de ${text(entry, "columnName")}`,
            )
          : null,
      };
    case "card.restored":
      return {
        actor,
        lead: L("restored card", "restauró la tarjeta"),
        subject: title,
        detail: text(entry, "columnName")
          ? L(
              `to ${text(entry, "columnName")}`,
              `a ${text(entry, "columnName")}`,
            )
          : null,
      };
    case "column.created":
      return {
        actor,
        lead: L("added column", "añadió la columna"),
        subject: name,
        detail: null,
      };
    case "column.updated": {
      const previous = text(entry, "previousName");
      return {
        actor,
        lead: L("renamed column", "renombró la columna"),
        subject: previous ?? name,
        detail:
          previous && name && previous !== name
            ? L(`to ${name}`, `a ${name}`)
            : null,
      };
    }
    case "column.moved":
      return {
        actor,
        lead: L("moved column", "movió la columna"),
        subject: name,
        detail: null,
      };
    case "column.deleted":
      return {
        actor,
        lead: L(
          "permanently deleted column",
          "eliminó la columna para siempre",
        ),
        subject: name,
        detail: null,
      };
    case "column.archived": {
      const count = entry.metadata.cardCount;
      return {
        actor,
        lead: L("archived column", "archivó la columna"),
        subject: name,
        detail:
          typeof count === "number" && count > 0
            ? L(
                `with ${count} card${count === 1 ? "" : "s"}`,
                `con ${count} tarjeta${count === 1 ? "" : "s"}`,
              )
            : null,
      };
    }
    case "column.restored": {
      const count = entry.metadata.cardCount;
      return {
        actor,
        lead: L("restored column", "restauró la columna"),
        subject: name,
        detail:
          typeof count === "number" && count > 0
            ? L(
                `with ${count} card${count === 1 ? "" : "s"}`,
                `con ${count} tarjeta${count === 1 ? "" : "s"}`,
              )
            : null,
      };
    }
    case "board.created": {
      const template = text(entry, "templateName");
      return {
        actor,
        lead: L("created the board", "creó el tablero"),
        subject: name,
        detail: template
          ? L(`from the ${template} template`, `desde la plantilla ${template}`)
          : null,
      };
    }
    case "board.updated": {
      const previous = text(entry, "previousName");
      return {
        actor,
        lead: L("renamed the board", "renombró el tablero"),
        subject: previous,
        detail: name ? L(`to ${name}`, `a ${name}`) : null,
      };
    }
    case "label.created":
      return {
        actor,
        lead: L("created label", "creó la etiqueta"),
        subject: name,
        detail: null,
      };
    case "label.deleted":
      return {
        actor,
        lead: L("deleted label", "eliminó la etiqueta"),
        subject: name,
        detail: null,
      };
    case "comment.created":
      return {
        actor,
        lead: L("commented on card", "comentó en la tarjeta"),
        subject: title,
        detail: null,
      };
    case "comment.updated":
      return {
        actor,
        lead: L(
          "edited a comment on card",
          "editó un comentario en la tarjeta",
        ),
        subject: title,
        detail: null,
      };
    case "comment.deleted":
      return {
        actor,
        lead: L(
          "deleted a comment on card",
          "eliminó un comentario en la tarjeta",
        ),
        subject: title,
        detail: null,
      };
    case "checklist.created":
      return {
        actor,
        lead: L("added checklist item", "añadió un elemento a la lista"),
        subject: text(entry, "itemTitle"),
        detail: title ? L(`to ${title}`, `a ${title}`) : null,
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
            ? L("completed checklist item", "completó un elemento de la lista")
            : L("reopened checklist item", "reabrió un elemento de la lista"),
        subject: text(entry, "itemTitle"),
        detail:
          [title ? L(`on ${title}`, `en ${title}`) : null, progress]
            .filter(Boolean)
            .join(" \u00b7 ") || null,
      };
    }
    case "checklist.updated": {
      const previous = text(entry, "previousItemTitle");
      const itemTitle = text(entry, "itemTitle");
      return {
        actor,
        lead: L("renamed checklist item", "renombró un elemento de la lista"),
        subject: previous ?? itemTitle,
        detail:
          previous && itemTitle && previous !== itemTitle
            ? L(`to ${itemTitle}`, `a ${itemTitle}`)
            : title
              ? L(`on ${title}`, `en ${title}`)
              : null,
      };
    }
    case "checklist.deleted":
      return {
        actor,
        lead: L("removed checklist item", "quitó un elemento de la lista"),
        subject: text(entry, "itemTitle"),
        detail: title ? L(`from ${title}`, `de ${title}`) : null,
      };
    case "automation.created":
    case "automation.updated":
    case "automation.deleted":
      return {
        actor,
        lead:
          entry.action === "automation.created"
            ? L("created automation rule", "creó una regla de automatización")
            : entry.action === "automation.updated"
              ? L("edited automation rule", "editó una regla de automatización")
              : L(
                  "deleted automation rule",
                  "eliminó una regla de automatización",
                ),
        subject: text(entry, "rule"),
        detail: null,
      };
    case "automation.disabled":
      return {
        actor: L("Automation", "Automatización"),
        lead: L("switched off rule", "desactivó la regla"),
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
          ? L("moved card", "movió la tarjeta")
          : entry.action === "automation.assigned"
            ? L("assigned card", "asignó la tarjeta")
            : entry.action === "automation.labeled"
              ? L("labelled card", "etiquetó la tarjeta")
              : L("archived card", "archivó la tarjeta");
      const parts = [
        text(entry, "detail"),
        text(entry, "rule")
          ? L(`rule: ${text(entry, "rule")}`, `regla: ${text(entry, "rule")}`)
          : null,
        entry.actorName
          ? L(
              `triggered by ${entry.actorName}`,
              `activada por ${entry.actorName}`,
            )
          : null,
      ].filter(Boolean);
      return {
        actor: L("Automation", "Automatización"),
        lead: verb,
        subject: title,
        detail: parts.join(" \u00b7 ") || null,
      };
    }
    case "attachment.created":
      return {
        actor,
        lead: L("attached file", "adjuntó un archivo"),
        subject: text(entry, "name"),
        detail: title ? L(`to ${title}`, `a ${title}`) : null,
      };
    case "attachment.deleted":
      return {
        actor,
        lead: L("removed attachment", "quitó un adjunto"),
        subject: text(entry, "name"),
        detail: title ? L(`from ${title}`, `de ${title}`) : null,
      };
    case "dependency.created":
      return {
        actor,
        lead: L(
          "marked card as blocked by",
          "marcó la tarjeta como bloqueada por",
        ),
        subject: text(entry, "dependsOnTitle"),
        detail: title,
      };
    case "dependency.deleted":
      return {
        actor,
        lead: L(
          "removed a blocker from card",
          "quitó un bloqueo de la tarjeta",
        ),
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
            ? L("created custom field", "creó un campo personalizado")
            : entry.action === "custom_field.updated"
              ? L("updated custom field", "actualizó un campo personalizado")
              : L("deleted custom field", "eliminó un campo personalizado"),
        subject: text(entry, "name"),
        detail: title,
      };
    case "member.joined":
      return {
        actor: text(entry, "memberName") ?? actor,
        lead: L("joined the board", "se unió al tablero"),
        subject: null,
        detail: text(entry, "role")
          ? L(`as ${text(entry, "role")}`, `como ${text(entry, "role")}`)
          : null,
      };
    case "member.role_changed": {
      const from = text(entry, "previousRole");
      const to = text(entry, "role");
      return {
        actor,
        lead: L("changed the role of", "cambió el rol de"),
        subject: text(entry, "memberName"),
        detail:
          from && to
            ? L(
                L(`from ${from} to ${to}`, `de ${from} a ${to}`),
                `de ${from} a ${to}`,
              )
            : to
              ? L(`to ${to}`, `a ${to}`)
              : null,
      };
    }
    case "member.removed":
      return {
        actor,
        lead: L("removed", "expulsó a"),
        subject: text(entry, "memberName"),
        detail: L("from the board", "del tablero"),
      };
    case "member.left":
      return {
        actor: text(entry, "memberName") ?? actor,
        lead: L("left the board", "salió del tablero"),
        subject: null,
        detail: null,
      };
    case "invitation.revoked":
      // No invitee email in metadata on purpose: activity is readable
      // by every member, pending invitations are owner-only.
      return {
        actor,
        lead: L("revoked an invitation", "revocó una invitación"),
        subject: null,
        detail: text(entry, "role")
          ? L(
              `for ${text(entry, "role") === "editor" ? "an" : "a"} ${text(entry, "role")} invitation`,
              `de una invitación de ${text(entry, "role") === "editor" ? "editor" : "espectador"}`,
            )
          : null,
      };
    case "ownership.requested":
      return {
        actor,
        lead: L("offered ownership to", "ofreció la propiedad a"),
        subject: text(entry, "toName"),
        detail: null,
      };
    case "ownership.transferred":
      return {
        actor,
        lead: L("transferred ownership to", "transfirió la propiedad a"),
        subject: text(entry, "toName"),
        detail: null,
      };
    case "ownership.cancelled":
      return {
        actor,
        lead: L(
          "cancelled an ownership transfer",
          "canceló una transferencia de propiedad",
        ),
        subject: null,
        detail: null,
      };
  }
}

/** Compact relative time for the activity timeline ("5m ago"). */
export function formatRelativeTime(
  iso: string,
  now: Date = new Date(),
  locale: ActivityLocale = "en",
): string {
  const es = locale === "es";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const seconds = Math.floor((now.getTime() - then) / 1000);
  if (seconds < 45) return es ? "ahora mismo" : "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60)
    return es
      ? `hace ${Math.max(1, minutes)} min`
      : `${Math.max(1, minutes)}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return es ? `hace ${hours} h` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return es ? `hace ${days} d` : `${days}d ago`;
  return new Date(then).toLocaleDateString(es ? "es-MX" : "en-US", {
    month: "short",
    day: "numeric",
    ...(new Date(then).getFullYear() === now.getFullYear()
      ? {}
      : { year: "numeric" }),
  });
}
