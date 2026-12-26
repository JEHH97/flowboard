"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable";
import {
  boardEventSchema,
  isOverdue,
  type ActivityEntry,
  type SequencedBoardEvent,
} from "@flowboard/shared";
import { LayoutDashboard, Plus } from "lucide-react";
import CardDetailsDialog from "./card-details-dialog";
import type { LiveChecklistEvent } from "./board/card-checklist";
import type { LiveCommentEvent } from "./board/card-comments";
import { ApiError, request } from "./board/api";
import AuthScreen from "./board/auth-screen";
import { CardFace } from "./board/card-item";
import BoardColumn from "./board/column";
import { ConfirmDialog, InviteDialog, TextDialog } from "./board/dialogs";
import ActivityPanel from "./board/activity-panel";
import { BoardHeading, Sidebar, TopBar } from "./board/chrome";
import GhostColumn from "./board/ghost-column";
import Toasts, { BoardSkeleton } from "./board/toasts";
import {
  applyBoardEvent,
  decideSeq,
  type BoardEventState,
} from "./board/realtime-events";
import type {
  Board,
  BoardLabel,
  BoardMember,
  BoardSummary,
  Card,
  Column,
  Filters,
  Toast,
  User,
  Viewer,
} from "./board/types";

const EMPTY_FILTERS: Filters = {
  query: "",
  label: "",
  assignee: "",
  overdueOnly: false,
};

/** How long a deletion can be undone before it reaches the server. */
const UNDO_WINDOW_MS = 6000;

type PendingDelete = {
  kind: "card" | "column";
  boardId: string;
  toastId: number;
  timer: ReturnType<typeof setTimeout>;
};

/** Accent-insensitive, case-insensitive folding for search. */
function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function localDayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export default function BoardApp() {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [board, setBoard] = useState<Board | null>(null);
  const [members, setMembers] = useState<BoardMember[]>([]);
  const [labels, setLabels] = useState<BoardLabel[]>([]);
  const [viewers, setViewers] = useState<Viewer[]>([]);
  const [connected, setConnected] = useState(false);
  const [dark, setDark] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [selectedCard, setSelectedCard] = useState<Card | null>(null);
  const [savingCard, setSavingCard] = useState(false);
  const [cardError, setCardError] = useState("");
  const [activeCard, setActiveCard] = useState<Card | null>(null);
  const [activeColumn, setActiveColumn] = useState<Column | null>(null);
  const [newColumnId, setNewColumnId] = useState<string | null>(null);
  const [newCardId, setNewCardId] = useState<string | null>(null);
  const [leavingColumnIds, setLeavingColumnIds] = useState<Set<string>>(
    new Set(),
  );
  const [movingIds, setMovingIds] = useState<Set<string>>(new Set());
  const [todayKey, setTodayKey] = useState(() => localDayKey(new Date()));
  const [boardDialog, setBoardDialog] = useState<
    "create" | "rename" | "delete" | null
  >(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [deleteColumnTarget, setDeleteColumnTarget] = useState<Column | null>(
    null,
  );
  const [boardMenuOpen, setBoardMenuOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  // Activity entries seen on the realtime stream this session; the
  // panel and card dialog merge them over their fetched pages.
  const [liveActivity, setLiveActivity] = useState<ActivityEntry[]>([]);
  // Comment mutations from the same stream; the open dialog merges
  // them over its fetched conversation, deduplicated by id.
  const [liveComments, setLiveComments] = useState<LiveCommentEvent[]>([]);
  // Latest checklist list per card from the same stream; the open
  // dialog replaces its items when the seq is newer than applied.
  const [liveChecklists, setLiveChecklists] = useState<LiveChecklistEvent[]>(
    [],
  );

  const boardRef = useRef<Board | null>(null);
  boardRef.current = board;
  const boardsRef = useRef<BoardSummary[]>([]);
  boardsRef.current = boards;
  const dragSnapshot = useRef<Board | null>(null);
  const draggingRef = useRef(false);
  const pendingDeletes = useRef(new Map<string, PendingDelete>());
  const loadSeq = useRef(0);
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reloadQueuedFor = useRef<string | null>(null);
  const boardScrollRef = useRef<HTMLDivElement>(null);
  const toastId = useRef(0);
  // Phase 2 incremental realtime: last applied board sequence, events
  // queued while dragging/resyncing, and a mirror of event-applied
  // state so queued events can drain against the freshest snapshot.
  const lastSeqRef = useRef<{ boardId: string; seq: number } | null>(null);
  const eventQueueRef = useRef<SequencedBoardEvent[]>([]);
  const resyncingRef = useRef(false);
  const eventStateRef = useRef<BoardEventState>({
    board: null,
    labels: [],
    members: [],
    boards: [],
  });
  eventStateRef.current = { board, labels, members, boards };
  const drainQueueRef = useRef<() => void>(() => undefined);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      // Enter opens a card; Space picks it up and drops it.
      keyboardCodes: {
        start: ["Space"],
        cancel: ["Escape"],
        end: ["Space", "Enter"],
      },
    }),
  );

  const pushToast = useCallback(
    (message: string, action?: { label: string; run: () => void }) => {
      const id = ++toastId.current;
      setToasts((current) => {
        const next = [
          ...current,
          { id, message, actionLabel: action?.label, onAction: action?.run },
        ];
        // Cap the stack without ever evicting an actionable (undo) toast.
        while (next.length > 4) {
          const evict = next.findIndex((toast) => !toast.actionLabel);
          if (evict === -1) break;
          next.splice(evict, 1);
        }
        return next;
      });
      setTimeout(
        () => setToasts((current) => current.filter((t) => t.id !== id)),
        // The undo toast expires with the undo window, never after it:
        // a visible Undo must always still be able to cancel the delete.
        action ? UNDO_WINDOW_MS : 4200,
      );
      return id;
    },
    [],
  );

  const loadBoard = useCallback(
    async (
      id?: string,
      options?: { realtime?: boolean; refreshList?: boolean },
    ) => {
      // A realtime reload for a board we already left must not pull us back.
      if (options?.realtime && id && boardRef.current?.id !== id) return null;
      const seq = ++loadSeq.current;
      // Realtime card/column events do not change the board list; only
      // fetch it when it can actually have changed.
      const available =
        options?.realtime && !options.refreshList && boardsRef.current.length
          ? boardsRef.current
          : await request<BoardSummary[]>("/boards");
      if (seq !== loadSeq.current) return null;
      setBoards(available);
      const boardId = id ?? available[0]?.id;
      if (!boardId) {
        setBoard(null);
        setMembers([]);
        setLabels([]);
        return null;
      }
      const [selected, boardMembers, boardLabels] = await Promise.all([
        request<Board>(`/boards/${boardId}`),
        request<BoardMember[]>(`/boards/${boardId}/members`),
        request<BoardLabel[]>(`/boards/${boardId}/labels`),
      ]);
      // A newer load started while this one was in flight; it wins.
      if (seq !== loadSeq.current) return null;
      // Items inside their undo window still exist on the server; keep
      // them hidden so a reload cannot resurrect them (and then leave a
      // ghost behind when the deferred DELETE lands).
      const pending = pendingDeletes.current;
      const visible: Board = {
        ...selected,
        columns: selected.columns
          .filter((column) => !pending.has(column.id))
          .map((column) => ({
            ...column,
            cards: column.cards.filter((card) => !pending.has(card.id)),
          })),
      };
      setBoard(visible);
      setMembers(boardMembers);
      setLabels(boardLabels);
      // Snapshot sequence anchors incremental events; anything queued
      // at or below it is a duplicate, the next seq applies, and a
      // further gap triggers another resync instead of guessing.
      eventStateRef.current = {
        board: visible,
        labels: boardLabels,
        members: boardMembers,
        boards: available,
      };
      lastSeqRef.current =
        typeof selected.realtimeSeq === "number"
          ? { boardId, seq: selected.realtimeSeq }
          : null;
      resyncingRef.current = false;
      drainQueueRef.current();
      // Keep an open card dialog in sync with the freshest copy; if the
      // card vanished elsewhere, close instead of editing a ghost.
      setSelectedCard((current) => {
        if (!current) return current;
        const fresh = visible.columns
          .flatMap((column) => column.cards)
          .find((card) => card.id === current.id);
        return fresh ?? null;
      });
      return visible;
    },
    [],
  );

  const scheduleReload = useCallback(
    (boardId: string, refreshList = false) => {
      if (draggingRef.current) {
        // Never swap the board under an active drag; reload right after.
        reloadQueuedFor.current = boardId;
        return;
      }
      if (reloadTimer.current) clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(() => {
        reloadTimer.current = null;
        void loadBoard(boardId, { realtime: true, refreshList }).catch(() => {
          resyncingRef.current = false;
        });
      }, 200);
    },
    [loadBoard],
  );

  // ---- Incremental realtime events (Phase 2) -----------------------------
  const commitEventState = useCallback((next: BoardEventState) => {
    eventStateRef.current = next;
    setBoard(next.board);
    setLabels(next.labels);
    setMembers(next.members);
    setBoards(next.boards);
    setSelectedCard((current) => {
      if (!current || !next.board) return current;
      return (
        next.board.columns
          .flatMap((column) => column.cards)
          .find((card) => card.id === current.id) ?? null
      );
    });
  }, []);

  const captureActivity = useCallback((event: SequencedBoardEvent) => {
    if (event.type === "activity.created") {
      setLiveActivity((current) =>
        current.some((entry) => entry.id === event.activity.id)
          ? current
          : [event.activity, ...current].slice(0, 100),
      );
      return;
    }
    if (event.type === "comment.created" || event.type === "comment.updated") {
      const comment = event.comment;
      setLiveComments((current) =>
        [
          ...current.filter(
            (entry) =>
              entry.type === "comment.deleted" ||
              entry.comment.id !== comment.id,
          ),
          { type: event.type, comment, occurredAt: event.occurredAt },
        ].slice(-100),
      );
    } else if (event.type === "comment.deleted") {
      setLiveComments((current) =>
        [
          ...current.filter(
            (entry) =>
              entry.type === "comment.deleted" ||
              entry.comment.id !== event.commentId,
          ),
          {
            type: "comment.deleted" as const,
            commentId: event.commentId,
            cardId: event.cardId,
            occurredAt: event.occurredAt,
          },
        ].slice(-100),
      );
    }

    if (event.type === "checklist.updated") {
      const checklist = event;
      setLiveChecklists((current) =>
        [
          ...current.filter((entry) => entry.cardId !== checklist.cardId),
          {
            cardId: checklist.cardId,
            items: checklist.items,
            checklistDone: checklist.checklistDone,
            checklistTotal: checklist.checklistTotal,
            seq: checklist.seq,
            occurredAt: checklist.occurredAt,
          },
        ].slice(-100),
      );
    }
  }, []);

  // The open dialog reports its merged conversation length so the
  // card face stays exact even if a realtime echo was missed.
  const updateCommentCount = useCallback((cardId: string, count: number) => {
    setBoard((current) => {
      if (!current) return current;
      let changed = false;
      const columns = current.columns.map((column) => ({
        ...column,
        cards: column.cards.map((card) => {
          if (card.id !== cardId || card.commentCount === count) return card;
          changed = true;
          return { ...card, commentCount: count };
        }),
      }));
      return changed ? { ...current, columns } : current;
    });
    setSelectedCard((current) =>
      current && current.id === cardId && current.commentCount !== count
        ? { ...current, commentCount: count }
        : current,
    );
  }, []);

  // Same for checklist progress: the dialog's merged list keeps the
  // card face exact even if a realtime echo was missed.
  const updateChecklistProgress = useCallback(
    (cardId: string, done: number, total: number) => {
      setBoard((current) => {
        if (!current) return current;
        let changed = false;
        const columns = current.columns.map((column) => ({
          ...column,
          cards: column.cards.map((card) => {
            if (
              card.id !== cardId ||
              (card.checklistDone === done && card.checklistTotal === total)
            )
              return card;
            changed = true;
            return { ...card, checklistDone: done, checklistTotal: total };
          }),
        }));
        return changed ? { ...current, columns } : current;
      });
      setSelectedCard((current) =>
        current &&
        current.id === cardId &&
        (current.checklistDone !== done || current.checklistTotal !== total)
          ? { ...current, checklistDone: done, checklistTotal: total }
          : current,
      );
    },
    [],
  );

  const applySequencedEvent = useCallback(
    (event: SequencedBoardEvent) => {
      if (boardRef.current?.id !== event.boardId) return;
      if (draggingRef.current || resyncingRef.current) {
        // Never swap the board under an active drag, and never apply
        // out of order while a snapshot resync is in flight.
        if (
          !eventQueueRef.current.some(
            (queued) => queued.eventId === event.eventId,
          )
        )
          eventQueueRef.current.push(event);
        return;
      }
      const lastSeq =
        lastSeqRef.current?.boardId === event.boardId
          ? lastSeqRef.current.seq
          : null;
      const decision = decideSeq(lastSeq, event.seq);
      if (decision === "duplicate") return;
      if (decision === "gap") {
        eventQueueRef.current.push(event);
        resyncingRef.current = true;
        scheduleReload(event.boardId);
        return;
      }
      const next = applyBoardEvent(
        eventStateRef.current,
        event,
        new Set(pendingDeletes.current.keys()),
      );
      lastSeqRef.current = { boardId: event.boardId, seq: event.seq };
      captureActivity(event);
      commitEventState(next);
    },
    [captureActivity, commitEventState, scheduleReload],
  );

  const drainEventQueue = useCallback(() => {
    if (draggingRef.current || resyncingRef.current) return;
    const boardId = boardRef.current?.id;
    if (!boardId) return;
    const queued = eventQueueRef.current
      .filter((event) => event.boardId === boardId)
      .sort((a, b) => a.seq - b.seq);
    eventQueueRef.current = eventQueueRef.current.filter(
      (event) => event.boardId !== boardId,
    );
    for (const event of queued) {
      const lastSeq =
        lastSeqRef.current?.boardId === boardId ? lastSeqRef.current.seq : null;
      const decision = decideSeq(lastSeq, event.seq);
      if (decision === "duplicate") continue;
      if (decision === "gap") {
        eventQueueRef.current.push(event);
        resyncingRef.current = true;
        scheduleReload(boardId);
        return;
      }
      const next = applyBoardEvent(
        eventStateRef.current,
        event,
        new Set(pendingDeletes.current.keys()),
      );
      lastSeqRef.current = { boardId, seq: event.seq };
      captureActivity(event);
      commitEventState(next);
    }
  }, [captureActivity, commitEventState, scheduleReload]);
  drainQueueRef.current = drainEventQueue;

  // ---- Deferred deletions with undo --------------------------------------
  const flushPendingDelete = useCallback(
    async (itemId: string) => {
      const entry = pendingDeletes.current.get(itemId);
      if (!entry) return;
      pendingDeletes.current.delete(itemId);
      clearTimeout(entry.timer);
      const path =
        entry.kind === "card"
          ? `/boards/${entry.boardId}/cards/${itemId}`
          : `/boards/${entry.boardId}/columns/${itemId}`;
      try {
        await request(path, { method: "DELETE" });
      } catch {
        pushToast(`Could not delete the ${entry.kind}. Restoring the board.`);
        if (boardRef.current?.id === entry.boardId)
          void loadBoard(entry.boardId).catch(() => undefined);
      }
    },
    [loadBoard, pushToast],
  );

  const cancelPendingDelete = useCallback((itemId: string) => {
    const entry = pendingDeletes.current.get(itemId);
    if (!entry) return false;
    pendingDeletes.current.delete(itemId);
    clearTimeout(entry.timer);
    return true;
  }, []);

  const schedulePendingDelete = useCallback(
    (
      kind: "card" | "column",
      boardId: string,
      itemId: string,
      message: string,
      onUndo: () => void,
    ) => {
      // Toast first, timer second: the toast's expiry is armed before the
      // delete timer, so Undo disappears before the DELETE can fire.
      const id = pushToast(message, {
        label: "Undo",
        run: () => {
          if (cancelPendingDelete(itemId)) onUndo();
        },
      });
      const timer = setTimeout(() => {
        void flushPendingDelete(itemId);
      }, UNDO_WINDOW_MS);
      pendingDeletes.current.set(itemId, {
        kind,
        boardId,
        toastId: id,
        timer,
      });
    },
    [cancelPendingDelete, flushPendingDelete, pushToast],
  );

  const dismissToast = useCallback(
    (id: number) => {
      // Dismissing an undo toast accepts the deletion: flush it now
      // instead of leaving a timer that resurrects on the next visit.
      for (const [itemId, entry] of pendingDeletes.current) {
        if (entry.toastId === id) void flushPendingDelete(itemId);
      }
      setToasts((current) => current.filter((t) => t.id !== id));
    },
    [flushPendingDelete],
  );

  // Closing the tab inside the undo window must not resurrect the item:
  // flush pending deletions with keepalive fetches on pagehide.
  useEffect(() => {
    const flushAll = () => {
      for (const [itemId, entry] of pendingDeletes.current) {
        clearTimeout(entry.timer);
        const path =
          entry.kind === "card"
            ? `/api/boards/${entry.boardId}/cards/${itemId}`
            : `/api/boards/${entry.boardId}/columns/${itemId}`;
        void fetch(path, {
          method: "DELETE",
          credentials: "include",
          keepalive: true,
        }).catch(() => undefined);
      }
      pendingDeletes.current.clear();
    };
    window.addEventListener("pagehide", flushAll);
    return () => window.removeEventListener("pagehide", flushAll);
  }, []);

  // Theme: the inline script in the layout already applied the stored/OS
  // choice to <html> before paint; sync state with it.
  useEffect(() => {
    setDark(document.documentElement.classList.contains("dark"));
  }, []);
  const toggleTheme = useCallback(() => {
    setDark((value) => {
      const next = !value;
      document.documentElement.classList.toggle("dark", next);
      window.localStorage.setItem("flowboard-theme", next ? "dark" : "light");
      return next;
    });
  }, []);

  // Keep "today" honest across midnight with the tab left open.
  useEffect(() => {
    const timer = setInterval(() => {
      setTodayKey((current) => {
        const next = localDayKey(new Date());
        return next === current ? current : next;
      });
    }, 30000);
    return () => clearInterval(timer);
  }, []);

  // Session bootstrap: /auth/me (null when anonymous), one refresh
  // attempt when the access token expired, then the auth screen.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const me = await request<User | null>("/auth/me");
        if (!me) {
          // /auth/me only answers null with no session at all; a stale
          // access token throws 401 instead and lands in the catch.
          if (!cancelled) setUser(null);
          return;
        }
        if (cancelled) return;
        await loadBoard();
        if (!cancelled) setUser(me);
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          try {
            await request("/auth/refresh", {
              method: "POST",
              body: JSON.stringify({}),
            });
            const me = await request<User | null>("/auth/me");
            if (cancelled) return;
            if (me) {
              await loadBoard();
              if (!cancelled) setUser(me);
            } else if (!cancelled) setUser(null);
            return;
          } catch {
            if (!cancelled) setUser(null);
            return;
          }
        }
        if (!cancelled) {
          setUser(null);
          pushToast(
            "Could not reach the service. Check your connection and try again.",
          );
        }
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadBoard, pushToast]);

  // Realtime presence + incremental board events, with reconnect
  // backoff so a server restart or network blip self-heals. Missed
  // events are detected by sequence (sync.hello / gaps) and resynced
  // from a snapshot; the common path applies events in place.
  useEffect(() => {
    if (!board?.id) return;
    const boardId = board.id;
    let socket: WebSocket | undefined;
    let cancelled = false;
    let attempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      void fetch("/api/runtime-config", { cache: "no-store" })
        .then(async (response) => {
          if (!response.ok)
            throw new Error("Runtime configuration unavailable");
          return (await response.json()) as { webSocketUrl: string };
        })
        .then(({ webSocketUrl }) =>
          request<{ ticket: string }>(`/boards/${boardId}/live-ticket`, {
            method: "POST",
            body: JSON.stringify({}),
          }).then(({ ticket }) => ({ ticket, webSocketUrl })),
        )
        .then(({ ticket, webSocketUrl }) => {
          if (cancelled) return;
          const socketUrl = new URL(
            `/boards/${boardId}/live?ticket=${encodeURIComponent(ticket)}`,
            webSocketUrl || window.location.origin,
          );
          if (socketUrl.protocol === "https:") socketUrl.protocol = "wss:";
          else if (socketUrl.protocol === "http:") socketUrl.protocol = "ws:";
          const connection = new WebSocket(socketUrl);
          socket = connection;
          connection.onopen = () => {
            attempt = 0;
            setConnected(true);
            // No blind reload on reconnect: sync.hello carries the
            // board sequence and only a mismatch triggers a resync.
          };
          connection.onclose = () => {
            if (cancelled) return;
            setConnected(false);
            setViewers([]);
            const delay = Math.min(1000 * 2 ** attempt, 15000);
            attempt += 1;
            reconnectTimer = setTimeout(connect, delay);
          };
          connection.onmessage = (event) => {
            let raw: unknown;
            try {
              raw = JSON.parse(event.data);
            } catch {
              return;
            }
            const parsed = boardEventSchema.safeParse(raw);
            if (!parsed.success) return;
            const message = parsed.data;
            if (message.boardId !== boardId) return;
            if (message.type === "presence.snapshot") {
              setViewers(message.users);
              return;
            }
            if (message.type === "sync.hello") {
              const lastSeq =
                lastSeqRef.current?.boardId === boardId
                  ? lastSeqRef.current.seq
                  : null;
              if (lastSeq === null || message.seq !== lastSeq) {
                // Missed events while disconnected (or no snapshot
                // anchor yet): resync once from a snapshot.
                if (!draggingRef.current) {
                  resyncingRef.current = true;
                  scheduleReload(boardId);
                } else {
                  reloadQueuedFor.current = boardId;
                }
              }
              return;
            }
            if (message.type === "board.deleted") {
              const lastSeq =
                lastSeqRef.current?.boardId === boardId
                  ? lastSeqRef.current.seq
                  : null;
              if (decideSeq(lastSeq, message.seq) === "duplicate") return;
              pushToast("This board was deleted by its owner.");
              setFilters(EMPTY_FILTERS);
              lastSeqRef.current = null;
              eventQueueRef.current = [];
              void loadBoard().catch(() => undefined);
              return;
            }
            applySequencedEvent(message);
          };
        })
        .catch(() => {
          if (cancelled) return;
          setConnected(false);
          const delay = Math.min(1000 * 2 ** attempt, 15000);
          attempt += 1;
          reconnectTimer = setTimeout(connect, delay);
        });
    };
    connect();
    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      socket?.close();
    };
  }, [board?.id, scheduleReload, pushToast, applySequencedEvent, loadBoard]);

  const readOnly = board?.role === "viewer";
  const filtersActive =
    filters.query.trim() !== "" ||
    filters.label !== "" ||
    filters.assignee !== "" ||
    filters.overdueOnly;

  const visibleColumns = useMemo<Column[]>(() => {
    if (!board) return [];
    if (!filtersActive) return board.columns;
    const tokens = fold(filters.query.trim()).split(/\s+/).filter(Boolean);
    return board.columns.map((column) => ({
      ...column,
      cards: column.cards.filter((card) => {
        if (tokens.length) {
          const assignee = members.find(
            (member) => member.id === card.assigneeId,
          );
          const haystack = fold(
            `${card.title} ${card.description ?? ""} ${card.labels.join(" ")} ${assignee?.displayName ?? ""}`,
          );
          if (!tokens.every((token) => haystack.includes(token))) return false;
        }
        if (filters.label && !card.labels.includes(filters.label)) return false;
        if (filters.assignee && card.assigneeId !== filters.assignee)
          return false;
        if (filters.overdueOnly && !(card.dueDate && isOverdue(card.dueDate)))
          return false;
        return true;
      }),
    }));
  }, [board, filters, filtersActive, members]);

  const stats = useMemo(() => {
    const cards = board?.columns.flatMap((column) => column.cards) ?? [];
    return {
      total: cards.length,
      overdue: cards.filter((card) => card.dueDate && isOverdue(card.dueDate))
        .length,
      dueToday: cards.filter(
        (card) =>
          card.dueDate && localDayKey(new Date(card.dueDate)) === todayKey,
      ).length,
      visible: visibleColumns.reduce(
        (sum, column) => sum + column.cards.length,
        0,
      ),
    };
  }, [board, visibleColumns, todayKey]);

  async function afterAuth(signedIn: User) {
    // Load first: if the board cannot load, the auth screen shows the
    // error instead of a signed-in empty workspace.
    await loadBoard();
    setUser(signedIn);
    return signedIn;
  }

  function selectBoard(id: string) {
    if (id === boardRef.current?.id) return;
    setFilters(EMPTY_FILTERS);
    setViewers([]);
    setConnected(false);
    setSelectedCard(null);
    setBoardMenuOpen(false);
    setActivityOpen(false);
    lastSeqRef.current = null;
    eventQueueRef.current = [];
    resyncingRef.current = false;
    void loadBoard(id).catch((error: unknown) =>
      pushToast(
        error instanceof Error ? error.message : "Could not load that board",
      ),
    );
  }

  async function logout() {
    // Pending deletions flush while the session is still valid.
    await Promise.all(
      [...pendingDeletes.current.keys()].map((itemId) =>
        flushPendingDelete(itemId),
      ),
    );
    try {
      await request("/auth/logout", {
        method: "POST",
        body: JSON.stringify({}),
      });
    } catch {
      // Local sign-out still applies if the network is gone.
    }
    setUser(null);
    setBoard(null);
    setBoards([]);
    setMembers([]);
    setLabels([]);
    setViewers([]);
    setConnected(false);
    setFilters(EMPTY_FILTERS);
    setSelectedCard(null);
    setToasts([]);
    setBoardDialog(null);
    lastSeqRef.current = null;
    eventQueueRef.current = [];
    resyncingRef.current = false;
    setInviteOpen(false);
    setDeleteColumnTarget(null);
    setBoardMenuOpen(false);
  }

  function markNewColumn(id: string) {
    setNewColumnId(id);
    setTimeout(
      () => setNewColumnId((current) => (current === id ? null : current)),
      700,
    );
  }
  function markNewCard(id: string) {
    setNewCardId(id);
    setTimeout(
      () => setNewCardId((current) => (current === id ? null : current)),
      700,
    );
  }

  async function createColumn(name: string) {
    if (!board) return;
    const boardId = board.id;
    try {
      const created = await request<Column>(`/boards/${boardId}/columns`, {
        method: "POST",
        body: JSON.stringify({ name }),
      });
      setBoard((current) =>
        current && current.id === boardId
          ? {
              ...current,
              // The realtime echo may land before this response; the
              // column must exist exactly once either way.
              columns: current.columns.some(
                (column) => column.id === created.id,
              )
                ? current.columns
                : [...current.columns, { ...created, cards: [] }],
            }
          : current,
      );
      markNewColumn(created.id);
      pushToast(`Column “${created.name}” added.`);
      requestAnimationFrame(() =>
        boardScrollRef.current?.scrollTo({
          left: boardScrollRef.current.scrollWidth,
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)")
            .matches
            ? "auto"
            : "smooth",
        }),
      );
    } catch (error) {
      pushToast(
        error instanceof Error ? error.message : "Could not add the column",
      );
      throw error;
    }
  }

  async function renameColumn(column: Column, name: string) {
    if (!board) return;
    const boardId = board.id;
    try {
      const updated = await request<Column>(
        `/boards/${boardId}/columns/${column.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({ name, version: column.version }),
        },
      );
      setBoard((current) =>
        current && current.id === boardId
          ? {
              ...current,
              columns: current.columns.map((item) =>
                item.id === column.id
                  ? { ...item, name: updated.name, version: updated.version }
                  : item,
              ),
            }
          : current,
      );
    } catch (error) {
      pushToast(
        error instanceof Error ? error.message : "Could not rename column",
      );
      if (boardRef.current?.id === boardId)
        await loadBoard(boardId).catch(() => undefined);
    }
  }

  function deleteColumn(column: Column) {
    if (!board) return;
    if (pendingDeletes.current.has(column.id)) return;
    const boardId = board.id;
    setDeleteColumnTarget(null);
    // Cards inside this column with their own pending deletion are
    // superseded by the column deletion: cancel their timers (and their
    // undo toasts) so undoing the column restores everything coherently.
    for (const card of column.cards) {
      const entry = pendingDeletes.current.get(card.id);
      if (entry) {
        cancelPendingDelete(card.id);
        setToasts((current) =>
          current.filter((toast) => toast.id !== entry.toastId),
        );
      }
    }
    setLeavingColumnIds((current) => new Set(current).add(column.id));
    // Collapse first, remove after the animation, delete on the server only
    // once the undo window closes — undo is then a perfect restore.
    setTimeout(() => {
      setBoard((current) =>
        current && current.id === boardId
          ? {
              ...current,
              columns: current.columns.filter((item) => item.id !== column.id),
            }
          : current,
      );
      setLeavingColumnIds((current) => {
        const next = new Set(current);
        next.delete(column.id);
        return next;
      });
      schedulePendingDelete(
        "column",
        boardId,
        column.id,
        `Column “${column.name}” deleted${
          column.cards.length
            ? ` with ${column.cards.length} card${column.cards.length === 1 ? "" : "s"}`
            : ""
        }.`,
        () => {
          markNewColumn(column.id);
          if (boardRef.current?.id === boardId)
            void loadBoard(boardId).catch(() => undefined);
        },
      );
    }, 320);
  }

  async function createCard(column: Column, title: string) {
    if (!board) return;
    const boardId = board.id;
    try {
      const created = await request<Card>(`/boards/${boardId}/cards`, {
        method: "POST",
        body: JSON.stringify({ title, columnId: column.id, labels: [] }),
      });
      setBoard((current) =>
        current && current.id === boardId
          ? {
              ...current,
              columns: current.columns.map((item) =>
                item.id === column.id &&
                !item.cards.some((card) => card.id === created.id)
                  ? { ...item, cards: [...item.cards, created] }
                  : item,
              ),
            }
          : current,
      );
      markNewCard(created.id);
      if (filtersActive)
        pushToast("Card added. It may be hidden by the active filters.");
    } catch (error) {
      pushToast(
        error instanceof Error ? error.message : "Could not add the card",
      );
      throw error;
    }
  }

  async function saveCard(changes: {
    title: string;
    description: string;
    assigneeId: string | null;
    labels: string[];
    dueDate: string | null;
  }) {
    if (!board || !selectedCard) return;
    const boardId = board.id;
    setSavingCard(true);
    setCardError("");
    try {
      await request(`/boards/${boardId}/cards/${selectedCard.id}`, {
        method: "PATCH",
        body: JSON.stringify({ ...changes, version: selectedCard.version }),
      });
      await loadBoard(boardId);
      setSelectedCard(null);
      pushToast("Card saved.");
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setCardError(
          "This card changed elsewhere while you were editing. Close and reopen it to see the latest version.",
        );
        void loadBoard(boardId).catch(() => undefined);
      } else {
        setCardError(
          error instanceof Error ? error.message : "Could not save card",
        );
      }
    } finally {
      setSavingCard(false);
    }
  }

  function deleteCard(card: Card) {
    if (!board) return;
    if (pendingDeletes.current.has(card.id)) return;
    const boardId = board.id;
    setSelectedCard(null);
    setBoard((current) =>
      current && current.id === boardId
        ? {
            ...current,
            columns: current.columns.map((item) => ({
              ...item,
              cards: item.cards.filter((entry) => entry.id !== card.id),
            })),
          }
        : current,
    );
    schedulePendingDelete(
      "card",
      boardId,
      card.id,
      `Card “${card.title}” deleted.`,
      () => {
        markNewCard(card.id);
        if (boardRef.current?.id === boardId)
          void loadBoard(boardId).catch(() => undefined);
      },
    );
  }

  async function createLabel(name: string, color: string) {
    if (!board) return;
    const boardId = board.id;
    const created = await request<BoardLabel>(`/boards/${boardId}/labels`, {
      method: "POST",
      body: JSON.stringify({ name, color }),
    });
    if (boardRef.current?.id !== boardId) return;
    setLabels((current) => [
      ...current.filter((label) => label.id !== created.id),
      created,
    ]);
  }

  // ---- Drag & drop -------------------------------------------------------
  function onDragStart(event: DragStartEvent) {
    draggingRef.current = true;
    dragSnapshot.current = boardRef.current;
    const data = event.active.data.current;
    if (data?.type === "card") setActiveCard(data.card as Card);
    if (data?.type === "column") setActiveColumn(data.column as Column);
  }

  function onDragOver(event: DragOverEvent) {
    const { active, over } = event;
    if (!over || !boardRef.current) return;
    const activeData = active.data.current;
    if (activeData?.type !== "card") return;
    const overData = over.data.current;
    const targetColumnId =
      overData?.type === "card"
        ? (overData.columnId as string)
        : overData?.type === "column-body"
          ? (overData.columnId as string)
          : overData?.type === "column"
            ? (overData.column as Column).id
            : null;
    if (!targetColumnId) return;
    setBoard((current) => {
      if (!current) return current;
      const source = current.columns.find((column) =>
        column.cards.some((card) => card.id === active.id),
      );
      const target = current.columns.find(
        (column) => column.id === targetColumnId,
      );
      if (!source || !target) return current;
      const moving = source.cards.find((card) => card.id === active.id);
      if (!moving) return current;
      const overIndex =
        overData?.type === "card"
          ? target.cards.findIndex((card) => card.id === over.id)
          : target.cards.length;
      const currentIndex = source.cards.findIndex(
        (card) => card.id === active.id,
      );
      if (source.id === target.id && currentIndex === overIndex) return current;
      const columns = current.columns.map((column) => ({
        ...column,
        cards: column.cards.filter((card) => card.id !== active.id),
      }));
      const destination = columns.find((column) => column.id === target.id);
      if (!destination) return current;
      const insertAt =
        overData?.type === "card"
          ? Math.max(
              0,
              destination.cards.findIndex((card) => card.id === over.id),
            )
          : destination.cards.length;
      destination.cards.splice(
        source.id === target.id && currentIndex < overIndex
          ? insertAt + 1
          : insertAt,
        0,
        moving,
      );
      return { ...current, columns };
    });
  }

  async function onDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    const snapshot = dragSnapshot.current;
    const current = boardRef.current;
    setActiveCard(null);
    setActiveColumn(null);
    dragSnapshot.current = null;
    draggingRef.current = false;
    const queuedReload = reloadQueuedFor.current;
    reloadQueuedFor.current = null;
    const finish = () => {
      if (queuedReload) {
        resyncingRef.current = true;
        scheduleReload(queuedReload);
      } else {
        // Apply events that arrived mid-drag, in sequence order.
        drainEventQueue();
      }
    };
    if (!current || !over) {
      if (snapshot) setBoard(snapshot);
      finish();
      return;
    }
    const activeData = active.data.current;

    if (activeData?.type === "column") {
      const column = activeData.column as Column;
      const overColumnId =
        over.data.current?.type === "column"
          ? (over.data.current.column as Column).id
          : over.data.current?.type === "column-body"
            ? (over.data.current.columnId as string)
            : over.data.current?.type === "card"
              ? (over.data.current.columnId as string)
              : null;
      if (!overColumnId || overColumnId === column.id) {
        finish();
        return;
      }
      const from = current.columns.findIndex((item) => item.id === column.id);
      const to = current.columns.findIndex((item) => item.id === overColumnId);
      if (from < 0 || to < 0 || from === to) {
        finish();
        return;
      }
      const reordered = arrayMove(current.columns, from, to);
      setBoard({ ...current, columns: reordered });
      const index = reordered.findIndex((item) => item.id === column.id);
      const previous = reordered[index - 1];
      const next = reordered[index + 1];
      setMovingIds((ids) => new Set(ids).add(column.id));
      try {
        const updated = await request<Column>(
          `/boards/${current.id}/columns/${column.id}/move`,
          {
            method: "PATCH",
            body: JSON.stringify({
              version: column.version,
              afterColumnId: previous?.id ?? null,
              beforeColumnId: previous ? null : (next?.id ?? null),
            }),
          },
        );
        setBoard((boardNow) =>
          boardNow
            ? {
                ...boardNow,
                columns: boardNow.columns.map((item) =>
                  item.id === column.id && updated.version >= item.version
                    ? {
                        ...item,
                        order: updated.order,
                        version: updated.version,
                      }
                    : item,
                ),
              }
            : boardNow,
        );
      } catch (error) {
        pushToast(
          error instanceof ApiError && error.status === 409
            ? "Someone else moved things first. Board refreshed."
            : "Column move could not be saved. Board refreshed.",
        );
        if (boardRef.current?.id === current.id)
          await loadBoard(current.id).catch(() => undefined);
      } finally {
        setMovingIds((ids) => {
          const next = new Set(ids);
          next.delete(column.id);
          return next;
        });
      }
      finish();
      return;
    }

    if (activeData?.type !== "card") {
      finish();
      return;
    }
    const moved = activeData.card as Card;
    const target = current.columns.find((column) =>
      column.cards.some((card) => card.id === moved.id),
    );
    if (!target) {
      finish();
      return;
    }
    const index = target.cards.findIndex((card) => card.id === moved.id);
    const snapshotColumn = snapshot?.columns.find((column) =>
      column.cards.some((card) => card.id === moved.id),
    );
    const snapshotIndex = snapshotColumn?.cards.findIndex(
      (card) => card.id === moved.id,
    );
    if (snapshotColumn?.id === target.id && snapshotIndex === index) {
      finish();
      return;
    }
    const previous = target.cards[index - 1];
    const next = target.cards[index + 1];
    setMovingIds((ids) => new Set(ids).add(moved.id));
    try {
      const updated = await request<Card>(
        `/boards/${current.id}/cards/${moved.id}/move`,
        {
          method: "PATCH",
          body: JSON.stringify({
            columnId: target.id,
            version: moved.version,
            afterCardId: previous?.id ?? null,
            beforeCardId: previous ? null : (next?.id ?? null),
          }),
        },
      );
      setBoard((boardNow) =>
        boardNow
          ? {
              ...boardNow,
              columns: boardNow.columns.map((column) => ({
                ...column,
                cards: column.cards.map((card) =>
                  card.id === moved.id && updated.version >= card.version
                    ? {
                        ...card,
                        order: updated.order,
                        version: updated.version,
                      }
                    : card,
                ),
              })),
            }
          : boardNow,
      );
    } catch (error) {
      pushToast(
        error instanceof ApiError && error.status === 409
          ? "Someone else moved that card first. Board refreshed."
          : "Move could not be saved. Board refreshed.",
      );
      if (boardRef.current?.id === current.id)
        await loadBoard(current.id).catch(() => undefined);
    } finally {
      setMovingIds((ids) => {
        const next = new Set(ids);
        next.delete(moved.id);
        return next;
      });
      finish();
    }
  }

  if (booting)
    return (
      <div className={dark ? "dark" : ""}>
        <BoardSkeleton />
      </div>
    );

  if (!user)
    return (
      <div className={dark ? "dark" : ""}>
        <AuthScreen
          dark={dark}
          onToggleTheme={toggleTheme}
          onLogin={async (email, password) =>
            afterAuth(
              await request<User>("/auth/login", {
                method: "POST",
                body: JSON.stringify({ email, password }),
              }),
            )
          }
          onRegister={async (displayName, email, password) =>
            afterAuth(
              await request<User>("/auth/register", {
                method: "POST",
                body: JSON.stringify({ displayName, email, password }),
              }),
            )
          }
          onDemo={async () =>
            afterAuth(
              await request<User>("/auth/login", {
                method: "POST",
                body: JSON.stringify({
                  email: "demo@flowboard.dev",
                  password: "flowboard-demo-password",
                }),
              }),
            )
          }
        />
        <Toasts toasts={toasts} onDismiss={dismissToast} />
      </div>
    );

  const todayLabel = new Date()
    .toLocaleDateString(undefined, {
      weekday: "long",
      month: "long",
      day: "numeric",
    })
    .toUpperCase();
  const activeViewers = viewers.length
    ? viewers
    : [{ userId: user.id, displayName: user.displayName }];

  return (
    <div className={dark ? "dark" : ""}>
      <main className="flex min-h-screen bg-bg text-ink">
        <Sidebar
          boards={boards}
          board={board}
          user={user}
          onSelectBoard={selectBoard}
          onNewBoard={() => setBoardDialog("create")}
          onLogout={() => void logout()}
        />
        <section className="flex min-w-0 flex-1 flex-col">
          <TopBar
            boards={boards}
            board={board}
            connected={connected}
            activeViewers={activeViewers}
            dark={dark}
            onSelectBoard={selectBoard}
            onNewBoard={() => setBoardDialog("create")}
            onInvite={() => setInviteOpen(true)}
            onOpenActivity={() => setActivityOpen(true)}
            onToggleTheme={toggleTheme}
            onLogout={() => void logout()}
          />
          {!board ? (
            <div className="grid flex-1 place-items-center px-4 py-16">
              <div className="animate-pop-in max-w-md text-center">
                <span className="mx-auto mb-5 grid h-14 w-14 place-items-center rounded-2xl bg-accent-soft text-accent">
                  <LayoutDashboard size={26} aria-hidden="true" />
                </span>
                <h1 className="font-display text-[1.625rem] leading-tight font-bold tracking-[-0.03em]">
                  No boards yet
                </h1>
                <p className="mt-2 text-sm leading-relaxed text-muted">
                  Create your first board and give your work a place to flow.
                </p>
                <button
                  type="button"
                  className="btn btn-primary mt-6"
                  onClick={() => setBoardDialog("create")}
                >
                  <Plus size={15} aria-hidden="true" /> Create a board
                </button>
              </div>
            </div>
          ) : (
            <>
              <BoardHeading
                board={board}
                todayLabel={todayLabel}
                stats={stats}
                filters={filters}
                filtersActive={filtersActive}
                labels={labels}
                members={members}
                boardMenuOpen={boardMenuOpen}
                onFiltersChange={setFilters}
                onClearFilters={() => setFilters(EMPTY_FILTERS)}
                onBoardMenuOpenChange={setBoardMenuOpen}
                onBoardDialog={setBoardDialog}
              />
              {/* Board */}
              <DndContext
                sensors={sensors}
                collisionDetection={closestCorners}
                onDragStart={onDragStart}
                onDragOver={(event) => onDragOver(event)}
                onDragEnd={(event) => void onDragEnd(event)}
                onDragCancel={() => {
                  if (dragSnapshot.current) setBoard(dragSnapshot.current);
                  setActiveCard(null);
                  setActiveColumn(null);
                  dragSnapshot.current = null;
                  draggingRef.current = false;
                  const queued = reloadQueuedFor.current;
                  reloadQueuedFor.current = null;
                  if (queued) scheduleReload(queued);
                  else if (boardRef.current)
                    scheduleReload(boardRef.current.id);
                }}
              >
                <div
                  ref={boardScrollRef}
                  className="board-scroll scrollbar-thin flex flex-1 items-start gap-4 overflow-x-auto px-4 py-5 sm:px-6"
                >
                  <SortableContext
                    items={visibleColumns.map(
                      (column) => `column:${column.id}`,
                    )}
                    strategy={horizontalListSortingStrategy}
                  >
                    {visibleColumns.map((column, index) => (
                      <BoardColumn
                        key={column.id}
                        column={column}
                        index={index}
                        labels={labels}
                        members={members}
                        readOnly={readOnly}
                        dragDisabled={filtersActive || movingIds.has(column.id)}
                        filtersActive={filtersActive}
                        movingIds={movingIds}
                        isNew={column.id === newColumnId}
                        isLeaving={leavingColumnIds.has(column.id)}
                        newCardId={newCardId}
                        onOpenCard={(card) => {
                          setCardError("");
                          setSelectedCard(card);
                        }}
                        onCreateCard={createCard}
                        onRename={renameColumn}
                        onDeleteRequest={setDeleteColumnTarget}
                      />
                    ))}
                  </SortableContext>
                  {!readOnly && <GhostColumn onCreate={createColumn} />}
                  {board.columns.length === 0 && (
                    <p className="w-64 shrink-0 pt-2 text-sm leading-relaxed text-muted sm:max-w-xs">
                      This board has no columns yet. Add the first one with the
                      framed box — “To do”, “Doing”, “Done” is a classic start.
                    </p>
                  )}
                </div>
                <DragOverlay
                  dropAnimation={{
                    duration: 220,
                    easing: "cubic-bezier(0.22,1,0.36,1)",
                  }}
                >
                  {activeCard ? (
                    <div className="w-[17.5rem]">
                      <CardFace
                        card={activeCard}
                        labels={labels}
                        members={members}
                        overlay
                      />
                    </div>
                  ) : activeColumn ? (
                    <div className="w-[19rem] rotate-2 rounded-2xl border border-accent/50 bg-muted-surface p-4 shadow-pop">
                      <p className="text-sm font-bold text-ink">
                        {activeColumn.name}
                      </p>
                      <p className="mt-1 text-xs text-muted">
                        {activeColumn.cards.length} cards
                      </p>
                    </div>
                  ) : null}
                </DragOverlay>
              </DndContext>
              <footer className="px-4 pb-5 text-xs text-muted sm:px-6">
                Showing {stats.visible} of {stats.total} cards · Changes save
                automatically
              </footer>
            </>
          )}
        </section>
      </main>

      <ActivityPanel
        boardId={board?.id ?? null}
        boardName={board?.name ?? ""}
        open={activityOpen && board !== null}
        liveEntries={liveActivity}
        onClose={() => setActivityOpen(false)}
      />
      <CardDetailsDialog
        card={selectedCard}
        boardId={board?.id ?? null}
        boardRole={board?.role ?? "viewer"}
        currentUser={user}
        liveActivity={liveActivity}
        liveComments={liveComments}
        liveChecklists={liveChecklists}
        members={members}
        labels={labels}
        open={selectedCard !== null}
        readOnly={readOnly}
        saving={savingCard}
        error={cardError}
        onClose={() => setSelectedCard(null)}
        onSave={saveCard}
        onCreateLabel={createLabel}
        onDelete={selectedCard ? () => deleteCard(selectedCard) : undefined}
        onCommentCount={updateCommentCount}
        onChecklistProgress={updateChecklistProgress}
      />
      <TextDialog
        open={boardDialog === "create"}
        title="Create a board"
        label="Board name"
        placeholder="e.g. Website relaunch"
        submitLabel="Create board"
        onCancel={() => setBoardDialog(null)}
        onSubmit={async (name) => {
          const created = await request<BoardSummary>("/boards", {
            method: "POST",
            body: JSON.stringify({ name }),
          });
          setBoardDialog(null);
          setFilters(EMPTY_FILTERS);
          setViewers([]);
          await loadBoard(created.id);
          pushToast(`Board “${name}” created.`);
        }}
      />
      <TextDialog
        open={boardDialog === "rename"}
        title="Rename board"
        label="Board name"
        initialValue={board?.name ?? ""}
        submitLabel="Save name"
        onCancel={() => setBoardDialog(null)}
        onSubmit={async (name) => {
          if (!board) return;
          await request(`/boards/${board.id}`, {
            method: "PATCH",
            body: JSON.stringify({ name }),
          });
          setBoardDialog(null);
          await loadBoard(board.id);
          pushToast("Board renamed.");
        }}
      />
      <ConfirmDialog
        open={boardDialog === "delete"}
        title="Delete this board?"
        message={`“${board?.name}” and all its columns and cards will be permanently deleted for everyone. This cannot be undone.`}
        confirmLabel="Delete board"
        onCancel={() => setBoardDialog(null)}
        onConfirm={async () => {
          if (!board) return;
          await request(`/boards/${board.id}`, { method: "DELETE" });
          setBoardDialog(null);
          await loadBoard();
          pushToast("Board deleted.");
        }}
      />
      <ConfirmDialog
        open={deleteColumnTarget !== null}
        title={`Delete “${deleteColumnTarget?.name}”?`}
        message={
          deleteColumnTarget?.cards.length
            ? `This column has ${deleteColumnTarget.cards.length} card${deleteColumnTarget.cards.length === 1 ? "" : "s"}. They will be deleted with it. You will have a few seconds to undo.`
            : "This empty column will be removed. You will have a few seconds to undo."
        }
        confirmLabel="Delete column"
        onCancel={() => setDeleteColumnTarget(null)}
        onConfirm={() => {
          if (deleteColumnTarget) deleteColumn(deleteColumnTarget);
        }}
      />
      <InviteDialog
        open={inviteOpen}
        onCancel={() => setInviteOpen(false)}
        onSubmit={async (email, role) => {
          if (!board) return;
          const result = await request<{ inviteUrl: string }>(
            `/boards/${board.id}/invites`,
            {
              method: "POST",
              body: JSON.stringify({ email, role }),
            },
          );
          setInviteOpen(false);
          try {
            await navigator.clipboard.writeText(result.inviteUrl);
            pushToast(`Invite link for ${email} copied to your clipboard.`);
          } catch {
            pushToast(`Invite created for ${email}: ${result.inviteUrl}`);
          }
        }}
      />
      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
