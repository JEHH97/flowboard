"use client";
import { useMemo, useState } from "react";
import type { Card, Column } from "../../../../shared/lib/board-types";
import { useI18n } from "../../../../shared/lib/i18n";

export default function CalendarView({
  columns,
  onOpenCard,
  onDueDate,
}: {
  columns: Column[];
  onOpenCard: (card: Card) => void;
  onDueDate: (card: Card, dueDate: string) => void;
}) {
  const { locale, t } = useI18n();
  const [mode, setMode] = useState<"month" | "week">("month");
  const [anchor, setAnchor] = useState(() => new Date());
  const days = useMemo(() => {
    const start = new Date(anchor);
    if (mode === "month") {
      start.setDate(1);
      start.setDate(1 - start.getDay());
    } else start.setDate(start.getDate() - start.getDay());
    return Array.from({ length: mode === "month" ? 42 : 7 }, (_, i) => {
      const day = new Date(start);
      day.setDate(start.getDate() + i);
      return day;
    });
  }, [anchor, mode]);
  const cards = columns.flatMap((c) => c.cards);
  const key = (date: Date) => date.toLocaleDateString("en-CA");
  return (
    <section
      className="scrollbar-thin min-h-0 flex-1 overflow-auto px-4 py-5 sm:px-6"
      aria-label={t("Calendar")}
    >
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-lg font-bold">
          {anchor.toLocaleDateString(locale === "es" ? "es-MX" : "en-US", {
            month: "long",
            year: "numeric",
          })}
        </h2>
        {(["month", "week"] as const).map((value) => (
          <button
            key={value}
            className={`btn ${mode === value ? "btn-primary" : "btn-soft"}`}
            onClick={() => setMode(value)}
          >
            {t(value === "month" ? "Month" : "Week")}
          </button>
        ))}
        <button className="btn btn-soft" onClick={() => setAnchor(new Date())}>
          {t("Today")}
        </button>
        <button
          className="btn btn-soft"
          aria-label={t("Previous")}
          onClick={() =>
            setAnchor((d) => {
              const n = new Date(d);
              n.setDate(n.getDate() - (mode === "month" ? 30 : 7));
              return n;
            })
          }
        >
          ‹
        </button>
        <button
          className="btn btn-soft"
          aria-label={t("Next")}
          onClick={() =>
            setAnchor((d) => {
              const n = new Date(d);
              n.setDate(n.getDate() + (mode === "month" ? 30 : 7));
              return n;
            })
          }
        >
          ›
        </button>
      </div>
      <div className="grid min-w-[720px] grid-cols-7 overflow-hidden rounded-2xl border border-line bg-surface">
        {days.map((day) => {
          const dayCards = cards.filter(
            (card) => card.dueDate && key(new Date(card.dueDate)) === key(day),
          );
          return (
            <div
              key={day.toISOString()}
              className={`min-h-28 border-r border-b border-line p-2 ${day.getMonth() !== anchor.getMonth() && mode === "month" ? "opacity-45" : ""}`}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                const id = e.dataTransfer.getData("text/flowboard-card");
                const card = cards.find((item) => item.id === id);
                if (card) {
                  const due = new Date(day);
                  due.setHours(12, 0, 0, 0);
                  onDueDate(card, due.toISOString());
                }
              }}
            >
              <div className="mb-1 text-xs font-bold text-muted">
                {day.getDate()}
              </div>
              <div className="space-y-1">
                {dayCards.map((card) => (
                  <button
                    key={card.id}
                    draggable
                    onDragStart={(e) =>
                      e.dataTransfer.setData("text/flowboard-card", card.id)
                    }
                    onClick={() => onOpenCard(card)}
                    className="block w-full truncate rounded-lg bg-accent-soft px-2 py-1 text-left text-xs font-semibold text-accent-strong"
                    title={card.title}
                  >
                    {card.title}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-sm text-muted">
        {t(
          "Drag a card to another day to change its due date. Cards without a due date stay in Board and Table views.",
        )}
      </p>
    </section>
  );
}
