"use client";
import { useEffect, useState } from "react";
import { Search, X } from "lucide-react";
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
export default function GlobalSearch({
  open,
  onClose,
  onOpen,
}: {
  open: boolean;
  onClose: () => void;
  onOpen: (r: Result) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<Result[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open || query.trim().length < 2) {
      setItems([]);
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
  }, [open, query]);
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/35 px-4 pt-[10vh]"
      onClick={onClose}
    >
      <section
        className="animate-pop-in w-full max-w-xl rounded-3xl bg-raised p-4 shadow-pop"
        role="dialog"
        aria-modal="true"
        aria-label={t("Search all boards")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2">
          <Search size={18} className="text-muted" />
          <input
            autoFocus
            className="input flex-1"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("Search all boards")}
            aria-label={t("Search all boards")}
          />
          <button
            className="icon-btn"
            onClick={onClose}
            aria-label={t("Close")}
          >
            <X size={17} />
          </button>
        </div>
        {error && <p className="mt-3 text-sm text-danger">{error}</p>}
        <div className="scrollbar-thin mt-3 max-h-[55vh] space-y-1 overflow-y-auto pr-1">
          {items.map((item) => (
            <button
              key={item.id}
              className="block w-full rounded-xl px-3 py-2 text-left hover:bg-hover"
              onClick={() => onOpen(item)}
            >
              <span className="block font-semibold">{item.title}</span>
              <span className="text-xs text-muted">
                {item.boardName} · {item.columnName}
              </span>
            </button>
          ))}
          {query.trim().length >= 2 && !items.length && !error && (
            <p className="px-3 py-4 text-sm text-muted">{t("No results")}</p>
          )}
          {cursor && (
            <button
              className="btn btn-soft w-full"
              onClick={() =>
                void request<{ items: Result[]; nextCursor: string | null }>(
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
      </section>
    </div>
  );
}
