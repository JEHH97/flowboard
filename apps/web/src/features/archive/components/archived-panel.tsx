"use client";

import { useI18n } from "../../../shared/lib/i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  formatRelativeTime,
  type ArchivedBoard,
  type ArchivedCardRecord,
  type ArchivedColumnRecord,
} from "@flowboard/shared";
import {
  Archive,
  ArchiveRestore,
  Columns3,
  ListChecks,
  MessageSquare,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { request } from "../../../shared/lib/board-api";
import { ConfirmDialog } from "../../../shared/ui/dialogs";
import { useFocusTrap } from "../../../shared/lib/focus-trap";
import type { BoardLabel } from "../../../shared/lib/board-types";

/** Accent-insensitive, case-insensitive folding for search. */
function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

type DeleteTarget =
  | { kind: "card"; card: ArchivedCardRecord }
  | { kind: "column"; column: ArchivedColumnRecord };

function countsLabel(commentCount: number, checklistTotal: number): string {
  const parts: string[] = [];
  if (commentCount)
    parts.push(`${commentCount} comment${commentCount === 1 ? "" : "s"}`);
  if (checklistTotal)
    parts.push(
      `${checklistTotal} checklist item${checklistTotal === 1 ? "" : "s"}`,
    );
  return parts.join(" · ");
}

function deleteMessage(target: DeleteTarget): string {
  if (target.kind === "card") {
    const counts = countsLabel(
      target.card.commentCount,
      target.card.checklistTotal,
    );
    return `“${target.card.title}” will be permanently deleted${
      counts ? `, along with its ${counts}` : ""
    }. Its activity history stays on the board. This cannot be undone.`;
  }
  const cards = target.column.cards;
  const commentCount = cards.reduce((sum, card) => sum + card.commentCount, 0);
  const checklistTotal = cards.reduce(
    (sum, card) => sum + card.checklistTotal,
    0,
  );
  const counts = countsLabel(commentCount, checklistTotal);
  return `Column “${target.column.name}” and its ${cards.length} card${
    cards.length === 1 ? "" : "s"
  } will be permanently deleted${counts ? `, along with ${counts}` : ""}. Their activity history stays on the board. This cannot be undone.`;
}

/**
 * Archived items (Phase 3d): the board's trash drawer. Everyone with
 * board access can look; editors and owners restore or permanently
 * delete. The list refetches whenever a realtime archive/restore/
 * delete lands (`liveVersion`), so an open drawer stays truthful
 * while teammates tidy up.
 */
export default function ArchivedPanel({
  boardId,
  boardName,
  open,
  readOnly,
  labels,
  liveVersion,
  onClose,
  onRestoreCard,
  onRestoreColumn,
  onDeleteCard,
  onDeleteColumn,
}: {
  boardId: string | null;
  boardName: string;
  open: boolean;
  readOnly: boolean;
  labels: BoardLabel[];
  liveVersion: number;
  onClose: () => void;
  onRestoreCard: (card: ArchivedCardRecord) => Promise<void>;
  onRestoreColumn: (column: ArchivedColumnRecord) => Promise<void>;
  onDeleteCard: (card: ArchivedCardRecord) => Promise<void>;
  onDeleteColumn: (column: ArchivedColumnRecord) => Promise<void>;
}) {
  const { t, locale } = useI18n();
  const [data, setData] = useState<ArchivedBoard | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  useFocusTrap(panelRef, open);
  const requestSeq = useRef(0);

  const fetchArchived = useCallback(async () => {
    if (!boardId) return;
    const seq = ++requestSeq.current;
    setLoading(true);
    setError("");
    try {
      const next = await request<ArchivedBoard>(`/boards/${boardId}/archived`);
      if (seq !== requestSeq.current) return;
      setData(next);
    } catch {
      if (seq !== requestSeq.current) return;
      setError(t("Could not load archived items. Check your connection."));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [boardId]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setDeleteTarget(null);
    void fetchArchived();
    searchRef.current?.focus({ preventScroll: true });
  }, [open, fetchArchived]);

  // A teammate archived/restored/deleted something: refresh in place
  // without dropping the search or scroll position.
  const firstLiveVersion = useRef(liveVersion);
  useEffect(() => {
    if (!open || liveVersion === firstLiveVersion.current) return;
    firstLiveVersion.current = liveVersion;
    void fetchArchived();
  }, [open, liveVersion, fetchArchived]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !deleteTarget) onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, deleteTarget]);

  const filtered = useMemo<ArchivedBoard>(() => {
    if (!data) return { cards: [], columns: [] };
    const tokens = fold(query.trim()).split(/\s+/).filter(Boolean);
    if (!tokens.length) return data;
    const matches = (text: string) =>
      tokens.every((token) => fold(text).includes(token));
    return {
      cards: data.cards.filter((card) =>
        matches(
          `${card.title} ${card.description ?? ""} ${card.columnName} ${card.labels.join(" ")}`,
        ),
      ),
      columns: data.columns.filter(
        (column) =>
          matches(column.name) ||
          column.cards.some((card) =>
            matches(`${card.title} ${card.labels.join(" ")}`),
          ),
      ),
    };
  }, [data, query]);

  if (!open) return null;

  const total = (data?.cards.length ?? 0) + (data?.columns.length ?? 0);
  const visibleTotal = filtered.cards.length + filtered.columns.length;

  async function act(id: string, run: () => Promise<void>) {
    if (busyId) return;
    setBusyId(id);
    setError("");
    try {
      await run();
      await fetchArchived();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("Something went wrong. Retry."),
      );
      await fetchArchived();
    } finally {
      setBusyId(null);
    }
  }

  const labelColor = (name: string) =>
    labels.find((label) => label.name === name)?.color ?? "#7aa58a";

  const actions = (
    id: string,
    title: string,
    onRestore: () => Promise<void>,
    onDelete: () => void,
  ) =>
    readOnly ? null : (
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-soft !min-h-9 !px-3 !py-1.5 text-[13px]"
          disabled={busyId !== null}
          aria-label={`${t("Restore")} ${title}`}
          onClick={() => void act(id, onRestore)}
        >
          <ArchiveRestore size={14} aria-hidden="true" />
          {busyId === id ? t("Working…") : t("Restore")}
        </button>
        <button
          type="button"
          className="btn !min-h-9 !px-3 !py-1.5 text-[13px] text-danger hover:bg-danger-soft"
          disabled={busyId !== null}
          aria-label={`${t("Delete permanently:")} ${title}`}
          onClick={onDelete}
        >
          <Trash2 size={14} aria-hidden="true" /> {t("Delete permanently")}{" "}
        </button>
      </div>
    );

  return (
    <div className="fixed inset-0 z-[var(--z-drawer)]" role="presentation">
      <button
        type="button"
        aria-label={t("Close archived items panel")}
        className="animate-fade-in absolute inset-0 cursor-default bg-[rgb(10_18_14/0.45)] backdrop-blur-[2px]"
        onClick={onClose}
      />
      <aside
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`${t("Archived items on")} ${boardName}`}
        className="animate-drawer-in absolute inset-y-0 right-0 flex w-full flex-col border-l border-line bg-raised shadow-pop sm:w-[27rem]"
      >
        <header className="border-b border-line px-5 py-4">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="eyebrow">{t("ARCHIVED ITEMS")}</p>
              <h2 className="font-display mt-0.5 truncate text-lg leading-tight font-bold tracking-[-0.02em] text-ink">
                {boardName}
              </h2>
              <p className="mt-0.5 text-xs text-muted">
                {readOnly
                  ? t("You can browse the trash; editors restore or delete.")
                  : t("Restore anything here, or delete it for good.")}
              </p>
            </div>
            <button
              type="button"
              className="icon-btn shrink-0"
              aria-label={t("Close archived items")}
              onClick={onClose}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          <label className="relative mt-4 block">
            <Search
              size={15}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted"
              aria-hidden="true"
            />
            <input
              ref={searchRef}
              className="input !pl-9"
              value={query}
              placeholder={t("Search archived items…")}
              aria-label={t("Search archived items")}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        </header>

        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-5 py-5">
          {error && (
            <div className="mb-4 rounded-xl bg-danger-soft px-3.5 py-2.5">
              <p className="text-sm font-medium text-danger" role="alert">
                {error}
              </p>
              <button
                type="button"
                className="btn btn-soft mt-2 !min-h-8 !px-3 !py-1 text-[13px]"
                onClick={() => void fetchArchived()}
              >
                {t("Retry")}{" "}
              </button>
            </div>
          )}
          {loading && !data ? (
            <div
              className="grid gap-3"
              aria-label={t("Loading archived items")}
            >
              {[0, 1, 2].map((index) => (
                <div key={index} className="skeleton h-24 w-full" />
              ))}
            </div>
          ) : total === 0 ? (
            <div className="animate-pop-in grid place-items-center px-4 py-12 text-center">
              <span className="mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-accent-soft text-accent">
                <Archive size={22} aria-hidden="true" />
              </span>
              <p className="font-display text-base font-bold text-ink">
                {t("Nothing archived yet")}{" "}
              </p>
              <p className="mt-1 max-w-64 text-sm leading-relaxed text-muted">
                {t(
                  "Archive a card or column and it will wait here — restorable exactly as it left.",
                )}{" "}
              </p>
            </div>
          ) : visibleTotal === 0 ? (
            <div className="animate-pop-in grid place-items-center px-4 py-12 text-center">
              <span className="mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-muted-surface text-muted">
                <Search size={22} aria-hidden="true" />
              </span>
              <p className="font-display text-base font-bold text-ink">
                {t("No archived items match")}{" "}
              </p>
              <p className="mt-1 max-w-64 text-sm leading-relaxed text-muted">
                {t(
                  "Try a different search — titles, columns and labels all count.",
                )}{" "}
              </p>
              <button
                type="button"
                className="btn btn-soft mt-4"
                onClick={() => setQuery("")}
              >
                {t("Clear search")}{" "}
              </button>
            </div>
          ) : (
            <div className="grid gap-6">
              {filtered.columns.length > 0 && (
                <section aria-label={t("Archived columns")}>
                  <h3 className="eyebrow !text-muted">
                    {t("Columns ·")} {filtered.columns.length}
                  </h3>
                  <ul className="mt-3 grid gap-3">
                    {filtered.columns.map((column) => {
                      const commentCount = column.cards.reduce(
                        (sum, card) => sum + card.commentCount,
                        0,
                      );
                      const checklistTotal = column.cards.reduce(
                        (sum, card) => sum + card.checklistTotal,
                        0,
                      );
                      return (
                        <li
                          key={column.id}
                          className="animate-pop-in rounded-2xl border border-line bg-surface p-4 shadow-card"
                        >
                          <p className="flex items-center gap-2 font-semibold text-ink">
                            <Columns3
                              size={15}
                              className="shrink-0 text-accent"
                              aria-hidden="true"
                            />
                            <span className="min-w-0 break-words">
                              {column.name}
                            </span>
                            <span className="tnum ml-auto shrink-0 rounded-full bg-muted-surface px-2 py-0.5 text-[11px] font-bold text-muted ring-1 ring-line">
                              {column.cards.length} {t("card")}{" "}
                              {column.cards.length === 1 ? "" : "s"}
                            </span>
                          </p>
                          <p className="mt-1 text-xs text-muted">
                            {t("Archived")}{" "}
                            <span
                              title={new Date(
                                column.archivedAt,
                              ).toLocaleString()}
                            >
                              {formatRelativeTime(
                                column.archivedAt,
                                new Date(),
                                locale,
                              )}
                            </span>
                            {column.archivedByName
                              ? ` by ${column.archivedByName}`
                              : ""}
                            {countsLabel(commentCount, checklistTotal)
                              ? ` · ${countsLabel(commentCount, checklistTotal)}`
                              : ""}
                          </p>
                          {column.cards.length > 0 && (
                            <ul className="mt-3 grid gap-1.5">
                              {column.cards.map((card) => (
                                <li
                                  key={card.id}
                                  className="flex items-center gap-2 rounded-lg bg-muted-surface/70 px-2.5 py-1.5 text-[13px] text-ink-soft"
                                >
                                  <span className="min-w-0 flex-1 truncate">
                                    {card.title}
                                  </span>
                                  {card.archivedAt && (
                                    <span className="shrink-0 rounded-full bg-surface px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-muted uppercase ring-1 ring-line">
                                      {t("Archived")}{" "}
                                    </span>
                                  )}
                                </li>
                              ))}
                            </ul>
                          )}
                          {actions(
                            column.id,
                            `column ${column.name}`,
                            () => onRestoreColumn(column),
                            () => setDeleteTarget({ kind: "column", column }),
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
              {filtered.cards.length > 0 && (
                <section aria-label={t("Archived cards")}>
                  <h3 className="eyebrow !text-muted">
                    {t("Cards ·")} {filtered.cards.length}
                  </h3>
                  <ul className="mt-3 grid gap-3">
                    {filtered.cards.map((card) => (
                      <li
                        key={card.id}
                        className="animate-pop-in rounded-2xl border border-line bg-surface p-4 shadow-card"
                      >
                        {card.labels.length > 0 && (
                          <div className="mb-2 flex flex-wrap gap-1.5">
                            {card.labels.map((label) => (
                              <span
                                key={label}
                                className="label-chip"
                                style={
                                  {
                                    "--label-color": labelColor(label),
                                  } as React.CSSProperties
                                }
                              >
                                {label}
                              </span>
                            ))}
                          </div>
                        )}
                        <p className="font-semibold break-words text-ink">
                          {card.title}
                        </p>
                        <p className="mt-1 text-xs text-muted">
                          {t("From")} {card.columnName} {t("· archived")}{" "}
                          <span
                            title={new Date(card.archivedAt).toLocaleString()}
                          >
                            {formatRelativeTime(
                              card.archivedAt,
                              new Date(),
                              locale,
                            )}
                          </span>
                          {card.archivedByName
                            ? ` by ${card.archivedByName}`
                            : ""}
                        </p>
                        {(card.commentCount > 0 || card.checklistTotal > 0) && (
                          <p className="tnum mt-2 flex items-center gap-3 text-xs text-muted">
                            {card.commentCount > 0 && (
                              <span className="inline-flex items-center gap-1">
                                <MessageSquare size={12} aria-hidden="true" />
                                {card.commentCount}
                              </span>
                            )}
                            {card.checklistTotal > 0 && (
                              <span className="inline-flex items-center gap-1">
                                <ListChecks size={12} aria-hidden="true" />
                                {card.checklistDone}/{card.checklistTotal}
                              </span>
                            )}
                          </p>
                        )}
                        {actions(
                          card.id,
                          `card ${card.title}`,
                          () => onRestoreCard(card),
                          () => setDeleteTarget({ kind: "card", card }),
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}
        </div>
      </aside>
      <ConfirmDialog
        open={deleteTarget !== null}
        title={
          deleteTarget?.kind === "column"
            ? `Delete “${deleteTarget.column.name}” permanently?`
            : t("Delete this card permanently?")
        }
        message={deleteTarget ? deleteMessage(deleteTarget) : ""}
        confirmLabel={t("Delete permanently")}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          const target = deleteTarget;
          setDeleteTarget(null);
          await act(
            target.kind === "card" ? target.card.id : target.column.id,
            () =>
              target.kind === "card"
                ? onDeleteCard(target.card)
                : onDeleteColumn(target.column),
          );
        }}
      />
    </div>
  );
}
