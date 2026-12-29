"use client";

import { useI18n } from "../../../shared/lib/i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  describeActivity,
  formatRelativeTime,
  type ActivityEntry,
  type ActivityPage,
} from "@flowboard/shared";
import { History, X } from "lucide-react";
import { request } from "../../../shared/lib/board-api";
import Avatar from "../../../shared/ui/avatar";
import { useFocusTrap } from "../../../shared/lib/focus-trap";

const PAGE_SIZE = 30;

function mergeEntries(
  fetched: ActivityEntry[],
  live: ActivityEntry[],
): ActivityEntry[] {
  const byId = new Map<string, ActivityEntry>();
  for (const entry of [...live, ...fetched]) byId.set(entry.id, entry);
  return [...byId.values()].sort(
    (a, b) =>
      b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
  );
}

export function ActivityTimeline({
  entries,
  compact = false,
}: {
  entries: ActivityEntry[];
  compact?: boolean;
}) {
  const { t, locale } = useI18n();
  const [, setTick] = useState(0);
  // Keep relative times honest while the panel stays open.
  useEffect(() => {
    const timer = setInterval(() => setTick((value) => value + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <ol className="relative grid gap-0" aria-label={t("Activity timeline")}>
      {entries.map((entry, index) => {
        const description = describeActivity(entry, locale);
        return (
          <li
            key={entry.id}
            className={`relative flex gap-3 last:pb-1 ${compact ? "pb-3.5" : "pb-5"}`}
          >
            {index < entries.length - 1 && (
              <span
                aria-hidden="true"
                className={`absolute w-px bg-line ${compact ? "top-7 left-[0.6875rem] h-[calc(100%-1.5rem)]" : "top-9 left-[0.9375rem] h-[calc(100%-2rem)]"}`}
              />
            )}
            <Avatar
              name={description.actor}
              seed={entry.actorId ?? description.actor}
              size={compact ? "sm" : "md"}
            />
            <div className="min-w-0 flex-1 pt-0.5">
              <p className="text-sm leading-snug text-ink-soft">
                <strong className="font-bold text-ink">
                  {description.actor}
                </strong>{" "}
                {description.lead}
                {description.subject && (
                  <>
                    {" "}
                    <span className="font-semibold break-words text-ink">
                      “{description.subject}”
                    </span>
                  </>
                )}
                {description.detail && (
                  <span className="text-muted"> {description.detail}</span>
                )}
              </p>
              <p
                className="tnum mt-0.5 text-xs text-muted"
                title={new Date(entry.createdAt).toLocaleString()}
              >
                {formatRelativeTime(entry.createdAt, new Date(), locale)}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function ActivityEmpty({ filtered }: { filtered?: boolean }) {
  const { t } = useI18n();
  return (
    <div className="animate-pop-in grid place-items-center px-4 py-12 text-center">
      <span className="mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-accent-soft text-accent">
        <History size={22} aria-hidden="true" />
      </span>
      <p className="font-display text-base font-bold text-ink">
        {filtered ? t("No activity on this card yet") : t("Nothing here yet")}
      </p>
      <p className="mt-1 max-w-60 text-sm leading-relaxed text-muted">
        {filtered
          ? t("Edits, moves and assignments will show up here as they happen.")
          : t(
              "Create or move a card and the story of this board will start here.",
            )}
      </p>
    </div>
  );
}

interface ActivityFeedState {
  entries: ActivityEntry[];
  nextCursor: string | null;
  loading: boolean;
  loadingMore: boolean;
  error: string;
}

/**
 * Fetches one activity feed (whole board, or one card when cardId is
 * set) and merges realtime entries on top, so an open panel updates
 * live without refetching or duplicating the fetched page.
 */
export function useActivityFeed(
  boardId: string | null,
  cardId: string | undefined,
  liveEntries: ActivityEntry[],
  enabled: boolean,
) {
  const { t } = useI18n();
  const [state, setState] = useState<ActivityFeedState>({
    entries: [],
    nextCursor: null,
    loading: false,
    loadingMore: false,
    error: "",
  });
  const requestSeq = useRef(0);

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      if (!boardId) return;
      const seq = ++requestSeq.current;
      setState((current) => ({
        ...current,
        loading: cursor === null,
        loadingMore: cursor !== null,
        error: "",
      }));
      const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (cursor) params.set("cursor", cursor);
      if (cardId) params.set("cardId", cardId);
      try {
        const page = await request<ActivityPage>(
          `/boards/${boardId}/activity?${params.toString()}`,
        );
        if (seq !== requestSeq.current) return;
        setState((current) => ({
          entries:
            cursor === null
              ? page.items
              : mergeEntries([...current.entries, ...page.items], []),
          nextCursor: page.nextCursor,
          loading: false,
          loadingMore: false,
          error: "",
        }));
      } catch {
        if (seq !== requestSeq.current) return;
        setState((current) => ({
          ...current,
          loading: false,
          loadingMore: false,
          error: t("Could not load activity. Check your connection and retry."),
        }));
      }
    },
    [boardId, cardId],
  );

  useEffect(() => {
    if (!enabled || !boardId) return;
    setState({
      entries: [],
      nextCursor: null,
      loading: true,
      loadingMore: false,
      error: "",
    });
    void fetchPage(null);
  }, [enabled, boardId, cardId, fetchPage]);

  const liveForFeed = useMemo(
    () =>
      liveEntries.filter(
        (entry) =>
          entry.boardId === boardId &&
          (!cardId ||
            (entry.entityType === "card" && entry.entityId === cardId) ||
            (entry.entityType === "comment" &&
              entry.metadata.cardId === cardId)),
      ),
    [liveEntries, boardId, cardId],
  );
  const entries = useMemo(
    () => mergeEntries(state.entries, liveForFeed),
    [state.entries, liveForFeed],
  );

  return {
    entries,
    loading: state.loading,
    loadingMore: state.loadingMore,
    error: state.error,
    hasMore: state.nextCursor !== null,
    loadMore: () => void fetchPage(state.nextCursor),
    retry: () => void fetchPage(null),
  };
}

export function ActivityFeedBody({
  feed,
  filtered,
  compact = false,
}: {
  feed: ReturnType<typeof useActivityFeed>;
  filtered?: boolean;
  compact?: boolean;
}) {
  const { t } = useI18n();
  if (feed.loading && feed.entries.length === 0)
    return (
      <div className="grid gap-4 py-2" aria-label={t("Loading activity")}>
        {[0, 1, 2, 3].map((index) => (
          <div key={index} className="flex items-start gap-3">
            <span className="skeleton h-8 w-8 shrink-0 !rounded-full" />
            <span className="grid flex-1 gap-2 pt-1">
              <span className="skeleton h-3.5 w-4/5" />
              <span className="skeleton h-3 w-16" />
            </span>
          </div>
        ))}
      </div>
    );
  if (feed.error && feed.entries.length === 0)
    return (
      <div className="grid place-items-center px-4 py-10 text-center">
        <p className="text-sm font-medium text-danger" role="alert">
          {feed.error}
        </p>
        <button
          type="button"
          className="btn btn-soft mt-4"
          onClick={feed.retry}
        >
          {t("Retry")}{" "}
        </button>
      </div>
    );
  if (feed.entries.length === 0) return <ActivityEmpty filtered={filtered} />;
  return (
    <>
      <ActivityTimeline entries={feed.entries} compact={compact} />
      {feed.error && (
        <p className="mt-2 text-sm font-medium text-danger" role="alert">
          {feed.error}
        </p>
      )}
      {feed.hasMore && (
        <button
          type="button"
          className="btn btn-soft mt-3 w-full"
          disabled={feed.loadingMore}
          onClick={feed.loadMore}
        >
          {feed.loadingMore ? t("Loading…") : t("Load earlier activity")}
        </button>
      )}
    </>
  );
}

export default function ActivityPanel({
  boardId,
  boardName,
  open,
  liveEntries,
  onClose,
}: {
  boardId: string | null;
  boardName: string;
  open: boolean;
  liveEntries: ActivityEntry[];
  onClose: () => void;
}) {
  const { t } = useI18n();
  const feed = useActivityFeed(boardId, undefined, liveEntries, open);
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  useFocusTrap(panelRef, open);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[var(--z-drawer)]" role="presentation">
      <button
        type="button"
        aria-label={t("Close activity panel")}
        className="animate-fade-in absolute inset-0 cursor-default bg-[rgb(10_18_14/0.45)] backdrop-blur-[2px]"
        onClick={onClose}
      />
      <aside
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`${t("Activity on")} ${boardName}`}
        className="animate-drawer-in absolute inset-y-0 right-0 flex w-full flex-col border-l border-line bg-raised shadow-pop sm:w-[26rem]"
      >
        <header className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <p className="eyebrow">{t("ACTIVITY")}</p>
            <h2 className="font-display mt-0.5 truncate text-lg leading-tight font-bold tracking-[-0.02em] text-ink">
              {boardName}
            </h2>
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">
              <span
                className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent"
                aria-hidden="true"
              />
              {t("Updates live as the board changes")}{" "}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="icon-btn shrink-0"
            aria-label={t("Close activity")}
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-5 py-5">
          <ActivityFeedBody feed={feed} />
        </div>
      </aside>
    </div>
  );
}
