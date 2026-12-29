"use client";
import { useMemo } from "react";
import type {
  BoardMember,
  Card,
  Column,
} from "../../../../shared/lib/board-types";
import { useI18n } from "../../../../shared/lib/i18n";

export default function TimelineView({
  columns,
  members,
  onOpenCard,
}: {
  columns: Column[];
  members: BoardMember[];
  onOpenCard: (card: Card) => void;
}) {
  const { t, formatDate } = useI18n();
  const rows = useMemo(
    () =>
      columns
        .flatMap((column) => column.cards.map((card) => ({ card, column })))
        .filter(({ card }) => card.startDate || card.dueDate)
        .sort(
          (a, b) =>
            new Date(a.card.startDate ?? a.card.dueDate ?? 0).getTime() -
            new Date(b.card.startDate ?? b.card.dueDate ?? 0).getTime(),
        ),
    [columns],
  );
  const min = rows.length
    ? Math.min(
        ...rows.map(({ card }) =>
          new Date(card.startDate ?? card.dueDate ?? Date.now()).getTime(),
        ),
      )
    : Date.now();
  const max = rows.length
    ? Math.max(
        ...rows.map(({ card }) =>
          new Date(card.dueDate ?? card.startDate ?? Date.now()).getTime(),
        ),
      )
    : Date.now() + 86400000;
  const span = Math.max(max - min, 86400000);
  return (
    <section
      className="scrollbar-thin min-h-0 flex-1 overflow-auto px-4 py-5 sm:px-6"
      aria-label={t("Timeline")}
    >
      <div className="rounded-2xl border border-line bg-surface p-4">
        <div className="mb-3 flex justify-between text-xs text-muted">
          <span>{formatDate(new Date(min))}</span>
          <span>{formatDate(new Date(max))}</span>
        </div>
        {rows.length === 0 ? (
          <p className="text-sm text-muted">
            {t("Cards with start or due dates appear here.")}
          </p>
        ) : (
          <div className="grid gap-2">
            {rows.map(({ card, column }) => {
              const start = new Date(
                card.startDate ?? card.dueDate ?? min,
              ).getTime();
              const end = Math.max(
                new Date(card.dueDate ?? card.startDate ?? start).getTime(),
                start + 3600000,
              );
              const left = ((start - min) / span) * 100;
              const width = Math.max(((end - start) / span) * 100, 2);
              const assignee = members.find(
                (m) => m.id === card.assigneeId,
              )?.displayName;
              return (
                <div
                  key={card.id}
                  className="grid grid-cols-[minmax(96px,132px)_1fr] items-center gap-2 text-sm sm:grid-cols-[minmax(120px,220px)_1fr] sm:gap-3"
                >
                  <button
                    type="button"
                    className="flex min-h-10 items-center truncate text-left font-semibold hover:underline"
                    onClick={() => onOpenCard(card)}
                    title={card.title}
                  >
                    {card.title}
                  </button>
                  <div className="timeline-track relative h-8 rounded-lg bg-muted-surface">
                    <button
                      type="button"
                      onClick={() => onOpenCard(card)}
                      className="timeline-bar absolute top-1 h-6 min-w-8 rounded-md bg-accent px-2 text-left text-xs font-bold text-white shadow-sm"
                      style={{
                        left: `${left}%`,
                        width: `${Math.min(width, 100 - left)}%`,
                      }}
                      title={`${column.name}${assignee ? ` · ${assignee}` : ""}`}
                    >
                      <span className="block truncate">{column.name}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

export function SwimlanesView({
  columns,
  members,
  onOpenCard,
}: {
  columns: Column[];
  members: BoardMember[];
  onOpenCard: (card: Card) => void;
}) {
  const { t } = useI18n();
  const lanes = [{ id: "", displayName: t("Unassigned") }, ...members];
  return (
    <section
      className="scrollbar-thin min-h-0 flex-1 overflow-auto px-4 py-5 sm:px-6"
      aria-label={t("Swimlanes")}
    >
      <div className="grid gap-4">
        {lanes.map((lane) => {
          const cards = columns.flatMap((column) =>
            column.cards
              .filter((c) => (c.assigneeId ?? "") === lane.id)
              .map((card) => ({ card, column })),
          );
          if (!cards.length) return null;
          return (
            <div
              key={lane.id || "unassigned"}
              className="rounded-2xl border border-line bg-surface p-4"
            >
              <h3 className="mb-3 font-bold">
                {lane.displayName}{" "}
                <span className="text-sm text-muted">({cards.length})</span>
              </h3>
              <div className="flex flex-wrap gap-2">
                {cards.map(({ card, column }) => (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => onOpenCard(card)}
                    className="max-w-64 rounded-xl bg-muted-surface px-3 py-2 text-left text-sm hover:bg-hover"
                  >
                    <span className="block truncate font-semibold">
                      {card.title}
                    </span>
                    <span className="text-xs text-muted">
                      {column.name}
                      {card.openBlockerCount
                        ? ` · ${t("Blocked")} (${card.openBlockerCount})`
                        : ""}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
