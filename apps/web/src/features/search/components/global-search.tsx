"use client";
import { useEffect, useRef, useState } from "react";
import { CalendarClock, Clock3, ListTodo, Search, Tag, X } from "lucide-react";
import { request } from "../../../shared/lib/board-api";
import { useI18n } from "../../../shared/lib/i18n";

interface Result {
  id: string;
  title: string;
  boardId: string;
  boardName: string;
  columnName: string;
  dueDate: string | null;
}

interface Suggestions {
  recent: Result[];
  assigned: Result[];
  overdue: Result[];
  labels: { name: string; color: string; count: number }[];
  counts: { assigned: number; overdue: number };
}

type Filter =
  | { kind: "scope"; scope: "recent" | "assigned" | "overdue" }
  | { kind: "label"; label: string };

/**
 * Search across every board the user belongs to. The empty state
 * teaches what can be searched instead of showing a blank box:
 * recent cards, cards assigned to me, overdue cards and the
 * labels in use — each one a real query against the search API,
 * so a suggestion always delivers what it promises.
 */
export default function GlobalSearch({
  open,
  onClose,
  onOpen,
}: {
  open: boolean;
  onClose: () => void;
  onOpen: (r: Result) => void;
}) {
  const { t, formatDate } = useI18n();
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<Result[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [suggestions, setSuggestions] = useState<Suggestions | null>(null);
  const [filter, setFilter] = useState<Filter | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  // Fresh palette on every open, with suggestions loaded up front.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setFilter(null);
    setItems([]);
    setCursor(null);
    setError("");
    request<Suggestions>("/search/suggestions")
      .then(setSuggestions)
      .catch((e: Error) => setError(e.message));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (filter) {
      const params =
        filter.kind === "scope"
          ? `scope=${filter.scope}`
          : `label=${encodeURIComponent(filter.label)}`;
      request<{ items: Result[]; nextCursor: string | null }>(
        `/search?${params}&limit=20`,
      )
        .then((data) => {
          setItems(data.items);
          setCursor(data.nextCursor);
          setError("");
        })
        .catch((e: Error) => setError(e.message));
      return;
    }
    if (query.trim().length < 2) {
      setItems([]);
      setCursor(null);
      return;
    }
    const timer = setTimeout(() => {
      request<{ items: Result[]; nextCursor: string | null }>(
        `/search?q=${encodeURIComponent(query.trim())}&limit=20`,
      )
        .then((data) => {
          setItems(data.items);
          setCursor(data.nextCursor);
          setError("");
        })
        .catch((e: Error) => setError(e.message));
    }, 250);
    return () => clearTimeout(timer);
  }, [open, query, filter]);

  if (!open) return null;

  const showingSuggestions = !filter && query.trim().length < 2;
  const filterLabel = filter
    ? filter.kind === "label"
      ? filter.label
      : filter.scope === "assigned"
        ? t("Assigned to me")
        : filter.scope === "overdue"
          ? t("Overdue")
          : t("Recent cards")
    : null;

  const resultRow = (item: Result) => (
    <button
      key={item.id}
      type="button"
      data-search-item
      className="block min-h-11 w-full rounded-xl px-3 py-2 text-left transition hover:bg-hover focus-visible:bg-hover focus-visible:outline-none"
      onClick={() => onOpen(item)}
    >
      <span className="block font-semibold">{item.title}</span>
      <span className="text-xs text-muted">
        {item.boardName} · {item.columnName}
        {item.dueDate
          ? ` · ${t("Due date")} ${formatDate(new Date(item.dueDate), {
              month: "short",
              day: "numeric",
            })}`
          : ""}
      </span>
    </button>
  );

  const scopeChip = (
    scope: "recent" | "assigned" | "overdue",
    label: string,
    icon: React.ReactNode,
    count: number | undefined,
  ) => (
    <button
      type="button"
      data-search-item
      className="search-chip inline-flex items-center gap-1.5 rounded-full bg-muted-surface px-3 py-1.5 text-sm font-semibold text-ink-soft ring-1 ring-line transition hover:bg-hover hover:text-ink focus-visible:outline-none"
      onClick={() => setFilter({ kind: "scope", scope })}
    >
      <span className="text-muted">{icon}</span>
      {label}
      {count !== undefined && count > 0 && (
        <span className="tnum text-xs text-muted">{count}</span>
      )}
    </button>
  );

  return (
    <div
      className="fixed inset-0 z-[var(--z-modal)] flex items-start justify-center bg-black/35 px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:pt-[10dvh]"
      onClick={onClose}
    >
      <section
        ref={panelRef}
        className="animate-pop-in flex max-h-[calc(100dvh-2rem)] w-full max-w-xl flex-col rounded-3xl bg-raised p-4 shadow-pop sm:max-h-[calc(100dvh-10dvh-2rem)]"
        role="dialog"
        aria-modal="true"
        aria-label={t("Search all boards")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          } else if (
            event.key === "ArrowDown" &&
            document.activeElement === inputRef.current
          ) {
            event.preventDefault();
            panelRef.current
              ?.querySelector<HTMLElement>("[data-search-item]")
              ?.focus();
          }
        }}
      >
        <div className="flex items-center gap-2">
          <Search size={18} className="shrink-0 text-muted" />
          <input
            ref={inputRef}
            autoFocus
            className="input flex-1"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (e.target.value.trim()) setFilter(null);
            }}
            placeholder={t("Search by title or description…")}
            aria-label={t("Search all boards")}
          />
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label={t("Close")}
          >
            <X size={17} />
          </button>
        </div>

        {filter && (
          <div className="mt-3 flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-3 py-1 text-sm font-semibold text-accent-strong">
              {filterLabel}
              <button
                type="button"
                aria-label={t("Clear search filter")}
                className="grid min-h-8 min-w-8 place-items-center rounded-full transition hover:text-ink focus-visible:outline-none"
                onClick={() => {
                  setFilter(null);
                  inputRef.current?.focus();
                }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </span>
          </div>
        )}

        {error && <p className="mt-3 text-sm text-danger">{error}</p>}

        <div className="scrollbar-thin mt-3 min-h-0 flex-1 overflow-y-auto pr-1">
          {showingSuggestions ? (
            <div className="space-y-4 px-1 pb-1">
              <p className="text-sm text-muted">
                {t(
                  "Try a word from a card title or description, or start from a suggestion:",
                )}
              </p>
              <div className="flex flex-wrap gap-2">
                {scopeChip(
                  "assigned",
                  t("Assigned to me"),
                  <ListTodo size={14} aria-hidden="true" />,
                  suggestions?.counts.assigned,
                )}
                {scopeChip(
                  "overdue",
                  t("Overdue"),
                  <CalendarClock size={14} aria-hidden="true" />,
                  suggestions?.counts.overdue,
                )}
                {scopeChip(
                  "recent",
                  t("Recent cards"),
                  <Clock3 size={14} aria-hidden="true" />,
                  undefined,
                )}
              </div>
              {suggestions && suggestions.labels.length > 0 && (
                <div>
                  <p className="eyebrow mb-2 flex items-center gap-1.5 !text-muted">
                    <Tag size={12} aria-hidden="true" /> {t("By label")}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {suggestions.labels.map((label) => (
                      <button
                        key={label.name}
                        type="button"
                        data-search-item
                        className="label-chip transition hover:ring-2 hover:ring-accent/40 focus-visible:outline-none"
                        style={
                          {
                            "--label-color": label.color,
                          } as React.CSSProperties
                        }
                        onClick={() =>
                          setFilter({ kind: "label", label: label.name })
                        }
                      >
                        {label.name}
                        <span className="tnum text-muted">{label.count}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {suggestions && suggestions.recent.length > 0 && (
                <div>
                  <p className="eyebrow mb-1 !text-muted">
                    {t("Recent cards")}
                  </p>
                  <div className="space-y-1">
                    {suggestions.recent.map(resultRow)}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-1">
              {items.map(resultRow)}
              {!items.length && !error && (
                <p className="px-3 py-4 text-sm text-muted">
                  {t("No results")}
                </p>
              )}
              {cursor && (
                <button
                  type="button"
                  className="btn btn-soft w-full"
                  onClick={() =>
                    void request<{
                      items: Result[];
                      nextCursor: string | null;
                    }>(
                      `/search?q=${encodeURIComponent(query.trim())}&limit=20&cursor=${encodeURIComponent(cursor)}`,
                    ).then((d) => {
                      setItems((c) => [...c, ...d.items]);
                      setCursor(d.nextCursor);
                    })
                  }
                >
                  {t("Load more")}
                </button>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
