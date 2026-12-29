"use client";
import { useMemo, useState } from "react";
import type {
  BoardLabel,
  BoardMember,
  Card,
  Column,
  CustomField,
} from "../../../../shared/lib/board-types";
import { useI18n } from "../../../../shared/lib/i18n";

type SortKey =
  "title" | "column" | "assignee" | "priority" | "due" | "checklist";
const priorityRank = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
  none: 4,
} as const;

export default function TableView({
  columns,
  members,
  labels,
  readOnly,
  onOpenCard,
  onUpdateCard,
  customFields = [],
  onCustomValue,
}: {
  columns: Column[];
  members: BoardMember[];
  labels: BoardLabel[];
  readOnly: boolean;
  onOpenCard: (card: Card) => void;
  onUpdateCard: (card: Card, patch: Partial<Card>) => void;
  customFields?: CustomField[];
  onCustomValue?: (
    card: Card,
    fieldId: string,
    value: string | number | null,
  ) => void;
}) {
  const { t, formatDate } = useI18n();
  const [sort, setSort] = useState<SortKey>("due");
  const [direction, setDirection] = useState(1);
  const rows = useMemo(() => {
    const all = columns.flatMap((column) =>
      column.cards.map((card) => ({ card, column })),
    );
    const value = (row: (typeof all)[number]) => {
      switch (sort) {
        case "title":
          return row.card.title.toLowerCase();
        case "column":
          return row.column.name.toLowerCase();
        case "assignee":
          return (
            members
              .find((m) => m.id === row.card.assigneeId)
              ?.displayName.toLowerCase() ?? "~"
          );
        case "priority":
          return priorityRank[row.card.priority ?? "none"];
        case "checklist":
          return row.card.checklistTotal
            ? (row.card.checklistDone ?? 0) / row.card.checklistTotal
            : -1;
        default:
          return row.card.dueDate
            ? new Date(row.card.dueDate).getTime()
            : Number.MAX_SAFE_INTEGER;
      }
    };
    return all.sort((a, b) => {
      const av = value(a);
      const bv = value(b);
      return (av < bv ? -1 : av > bv ? 1 : 0) * direction;
    });
  }, [columns, members, sort, direction]);
  const header = (key: SortKey, label: string, sticky = false) => (
    <th
      className={`px-3 py-2 text-left ${
        sticky
          ? "sticky left-0 z-[2] bg-muted-surface shadow-[1px_0_0_var(--line)]"
          : ""
      }`}
    >
      <button
        className="font-bold"
        onClick={() => {
          if (sort === key) setDirection((d) => -d);
          else {
            setSort(key);
            setDirection(1);
          }
        }}
      >
        {t(label)}
        {sort === key ? (direction > 0 ? " ↑" : " ↓") : ""}
      </button>
    </th>
  );
  return (
    <section
      className="table-view scrollbar-thin min-h-0 flex-1 overflow-auto px-4 py-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-6"
      aria-label={t("Table")}
    >
      <div className="scrollbar-thin overflow-x-auto rounded-2xl border border-line bg-surface">
        <table className="w-full min-w-[860px] text-sm">
          <thead className="bg-muted-surface text-muted">
            <tr>
              {header("title", t("Card"), true)}
              {header("column", t("Column"))}
              {header("assignee", t("Assignee"))}
              <th className="px-3 py-2 text-left">{t("Labels")}</th>
              {header("priority", t("Priority"))}
              {header("due", t("Due date"))}
              {header("checklist", t("Checklist"))}
              {customFields.map((f) => (
                <th key={f.id} className="px-3 py-2 text-left font-bold">
                  {f.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ card, column }) => (
              <tr key={card.id} className="border-t border-line hover:bg-hover">
                <td className="sticky left-0 z-[1] bg-surface px-3 py-2 shadow-[1px_0_0_var(--line)]">
                  <input
                    className="w-full min-w-48 bg-transparent font-semibold outline-none focus:underline"
                    defaultValue={card.title}
                    disabled={readOnly}
                    aria-label={`${t("Card title")} ${card.title}`}
                    onBlur={(e) => {
                      if (
                        e.target.value.trim() &&
                        e.target.value !== card.title
                      )
                        onUpdateCard(card, { title: e.target.value.trim() });
                    }}
                    onDoubleClick={() => onOpenCard(card)}
                  />
                </td>
                <td className="px-3 py-2">{column.name}</td>
                <td className="px-3 py-2">
                  {members.find((m) => m.id === card.assigneeId)?.displayName ??
                    "—"}
                </td>
                <td className="px-3 py-2">
                  {card.labels.map((name) => {
                    const label = labels.find((l) => l.name === name);
                    return (
                      <span
                        key={name}
                        className="mr-1 rounded-full px-2 py-0.5 text-xs font-semibold"
                        style={{
                          background: `${label?.color ?? "#888"}22`,
                          color: label?.color,
                        }}
                      >
                        {name}
                      </span>
                    );
                  })}
                </td>
                <td className="px-3 py-2">
                  <select
                    className="bg-transparent"
                    value={card.priority ?? "none"}
                    disabled={readOnly}
                    aria-label={t("Priority")}
                    onChange={(e) =>
                      onUpdateCard(card, {
                        priority: e.target.value as Card["priority"],
                      })
                    }
                  >
                    {["none", "low", "medium", "high", "urgent"].map((p) => (
                      <option key={p} value={p}>
                        {t(p)}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="px-3 py-2">
                  <input
                    type="date"
                    className="bg-transparent"
                    disabled={readOnly}
                    value={card.dueDate ? card.dueDate.slice(0, 10) : ""}
                    aria-label={t("Due date")}
                    onChange={(e) =>
                      onUpdateCard(card, {
                        dueDate: e.target.value
                          ? new Date(`${e.target.value}T12:00:00`).toISOString()
                          : null,
                      })
                    }
                  />
                  {card.dueDate && (
                    <span className="sr-only">
                      {formatDate(new Date(card.dueDate))}
                    </span>
                  )}
                </td>
                <td className="px-3 py-2">
                  {card.checklistTotal
                    ? `${card.checklistDone ?? 0}/${card.checklistTotal}`
                    : "—"}
                </td>
                {customFields.map((field) => {
                  const value = card.customValues?.[field.id] ?? "";
                  const save = (next: string) =>
                    onCustomValue?.(
                      card,
                      field.id,
                      next === ""
                        ? null
                        : field.type === "number"
                          ? Number(next)
                          : next,
                    );
                  return (
                    <td key={field.id} className="px-3 py-2">
                      {field.type === "select" ? (
                        <select
                          className="bg-transparent"
                          disabled={readOnly}
                          value={String(value)}
                          onChange={(e) => save(e.target.value)}
                        >
                          <option value="">—</option>
                          {field.options.map((o) => (
                            <option key={o} value={o}>
                              {o}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          className="w-28 bg-transparent outline-none focus:underline"
                          disabled={readOnly}
                          type={
                            field.type === "number"
                              ? "number"
                              : field.type === "date"
                                ? "date"
                                : "text"
                          }
                          defaultValue={String(value)}
                          onBlur={(e) => {
                            if (e.target.value !== String(value))
                              save(e.target.value);
                          }}
                        />
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
