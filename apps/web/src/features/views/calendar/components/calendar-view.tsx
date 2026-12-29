"use client";
import { useMemo, useRef, useState } from "react";
import { CalendarDays } from "lucide-react";
import type { Card, Column } from "../../../../shared/lib/board-types";
import { useI18n } from "../../../../shared/lib/i18n";

/**
 * One due card. Tapping the title opens the card; the calendar
 * button is the touch path to change the due date (dragging a chip
 * to another day still works with a mouse).
 */
function CalendarChip({
  card,
  onOpenCard,
  onDueDate,
}: {
  card: Card;
  onOpenCard: (card: Card) => void;
  onDueDate: (card: Card, dueDate: string) => void;
}) {
  const { t } = useI18n();
  const dateRef = useRef<HTMLInputElement>(null);
  return (
    <div
      draggable
      onDragStart={(e) =>
        e.dataTransfer.setData("text/flowboard-card", card.id)
      }
      className="calendar-chip flex items-stretch overflow-hidden rounded-lg bg-accent-soft text-accent-strong"
    >
      <button
        type="button"
        onClick={() => onOpenCard(card)}
        className="min-w-0 flex-1 truncate px-2 py-1 text-left text-xs font-semibold"
        title={card.title}
      >
        {card.title}
      </button>
      <button
        type="button"
        aria-label={`${t("Change due date")}: ${card.title}`}
        title={t("Change due date")}
        className="calendar-chip-date grid shrink-0 place-items-center px-1.5 transition hover:bg-accent/15 focus-visible:outline-none"
        onClick={() => {
          const input = dateRef.current;
          if (!input) return;
          try {
            input.showPicker();
          } catch {
            input.focus();
            input.click();
          }
        }}
      >
        <CalendarDays size={13} aria-hidden="true" />
      </button>
      <input
        ref={dateRef}
        type="date"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        value={card.dueDate ? card.dueDate.slice(0, 10) : ""}
        onChange={(e) => {
          if (!e.target.value) return;
          const due = new Date(`${e.target.value}T12:00:00`);
          onDueDate(card, due.toISOString());
        }}
      />
    </div>
  );
}

export default function CalendarView({
  columns,
  onOpenCard,
  onDueDate,
}: {
  columns: Column[];
  onOpenCard: (card: Card) => void;
  onDueDate: (card: Card, dueDate: string) => void;
}) {
  const { locale, t, formatDate } = useI18n();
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
  const cardsOn = (day: Date) =>
    cards.filter(
      (card) => card.dueDate && key(new Date(card.dueDate)) === key(day),
    );
  const agendaDays = days
    .map((day) => ({ day, dayCards: cardsOn(day) }))
    .filter(({ dayCards }) => dayCards.length > 0);
  const todayKey = key(new Date());
  return (
    <section
      className="scrollbar-thin min-h-0 flex-1 overflow-auto pb-[max(1.25rem,env(safe-area-inset-bottom))]"
      aria-label={t("Calendar")}
    >
      <div className="mb-4 flex flex-wrap items-center gap-2 px-4 pt-5 sm:px-6">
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

      {/* Phones: an agenda list instead of a 720px grid squeezed
          sideways. Same cards, same tap targets, no duplication of
          the date logic. */}
      <div className="space-y-4 px-4 sm:hidden">
        {agendaDays.length === 0 && (
          <p className="rounded-2xl border border-dashed border-line-strong px-4 py-8 text-center text-sm text-muted">
            {t("No cards due in this period.")}
          </p>
        )}
        {agendaDays.map(({ day, dayCards }) => (
          <div key={day.toISOString()}>
            <h3
              className={`mb-1.5 text-xs font-bold tracking-wide uppercase ${
                key(day) === todayKey ? "text-accent" : "text-muted"
              }`}
            >
              {formatDate(day, {
                weekday: "long",
                month: "long",
                day: "numeric",
              })}
            </h3>
            <div className="space-y-1.5">
              {dayCards.map((card) => (
                <CalendarChip
                  key={card.id}
                  card={card}
                  onOpenCard={onOpenCard}
                  onDueDate={onDueDate}
                />
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="mx-4 hidden min-w-[720px] grid-cols-7 overflow-clip rounded-2xl border border-line bg-surface sm:mx-6 sm:grid">
        {/* Weekday header stays visible while the grid scrolls. */}
        {days.slice(0, 7).map((day) => (
          <div
            key={`weekday-${day.getDay()}`}
            className="sticky top-0 z-10 border-r border-b border-line bg-muted-surface px-2 py-1.5 text-[11px] font-bold tracking-wide text-muted uppercase last:border-r-0"
          >
            {day.toLocaleDateString(locale === "es" ? "es-MX" : "en-US", {
              weekday: "short",
            })}
          </div>
        ))}
        {days.map((day) => {
          const dayCards = cardsOn(day);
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
              <div
                className={`mb-1 text-xs font-bold ${
                  key(day) === todayKey ? "text-accent" : "text-muted"
                }`}
              >
                {day.getDate()}
              </div>
              <div className="space-y-1">
                {dayCards.map((card) => (
                  <CalendarChip
                    key={card.id}
                    card={card}
                    onOpenCard={onOpenCard}
                    onDueDate={onDueDate}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-3 px-4 text-sm text-muted sm:px-6">
        <span className="sm:hidden">
          {t(
            "Tap a card to open it, or use its calendar button to change the due date.",
          )}
        </span>
        <span className="hidden sm:inline">
          {t(
            "Drag a card to another day to change its due date. Cards without a due date stay in Board and Table views.",
          )}
        </span>
      </p>
    </section>
  );
}
