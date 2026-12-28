"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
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
  automationReferences,
  boardEventSchema,
  type ActivityEntry,
  type AutomationEffect,
  type AutomationRecord,
  type MyTask,
  type NotificationRecord,
  type SequencedBoardEvent,
} from "@flowboard/shared";
import { LayoutDashboard, Plus } from "lucide-react";
import CardDetailsDialog from "../cards/components/card-details-dialog";
import type { LiveChecklistEvent } from "../checklists/components/card-checklist";
import type { LiveCommentEvent } from "../comments/components/card-comments";
import {
  ApiError,
  onSessionExpired,
  request,
} from "../../shared/lib/board-api";
import AuthScreen from "../auth/components/auth-screen";
import { CardFace } from "../cards/components/card-item";
import BoardColumn from "../columns/components/column";
import { ConfirmDialog, TextDialog } from "../../shared/ui/dialogs";
import ShareDialog from "../members/components/share-dialog";
import NewBoardDialog from "./components/new-board-dialog";
import ActivityPanel from "../activity/components/activity-panel";
import AutomationsPanel from "../automations/components/automations-panel";
import ArchivedPanel from "../archive/components/archived-panel";
import { BoardHeading, Sidebar, TopBar } from "./components/chrome";
import GhostColumn from "../columns/components/ghost-column";
import Toasts, { BoardSkeleton } from "../../shared/ui/toasts";
import TemplatesPanel from "../templates/components/templates-panel";
import CalendarView from "../views/calendar/components/calendar-view";
import TableView from "../views/table/components/table-view";
import GlobalSearch from "../search/components/global-search";
import PortabilityPanel from "../portability/components/portability-panel";
import SettingsPanel from "../settings/components/settings-panel";
import TimelineView, {
  SwimlanesView,
} from "../views/timeline/components/timeline-view";
import AnalyticsPanel from "../analytics/components/analytics-panel";
import {
  boardStats,
  filtersAreActive,
  selectVisibleColumns,
  type BoardViewMode,
} from "./store/board-store";
import CollaborationPanel, {
  CommandPalette,
  OnboardingCard,
  type CollaborationTab,
} from "../notifications/components/collaboration-panel";
import { I18nProvider, useI18n, type Locale } from "../../shared/lib/i18n";
import { resolveWebSocketBaseUrl } from "../../shared/lib/runtime-config";
import {
  applyBoardEvent,
  decideSeq,
  type BoardEventState,
} from "../../shared/lib/realtime-events";
import type {
  Board,
  BoardLabel,
  BoardMember,
  BoardSummary,
  Card,
  Column,
  Filters,
  MembersPanelData,
  Toast,
  User,
  Viewer,
} from "../../shared/lib/board-types";

const EMPTY_FILTERS: Filters = {
  query: "",
  label: "",
  assignee: "",
  priority: "",
  overdueOnly: false,
};

/** How long an Undo toast stays up. Archiving is already saved on
 * the server, so expiry only dismisses the shortcut — the item can
 * always be restored from Archived items. */
const UNDO_TOAST_MS = 8000;

function localDayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export default function BoardApp() {
  const [locale, setLocale] = useState<Locale>(() =>
    typeof window !== "undefined" &&
    (window.localStorage.getItem("flowboard-locale") === "es" ||
      (!window.localStorage.getItem("flowboard-locale") &&
        window.navigator.language.toLowerCase().startsWith("es")))
      ? "es"
      : "en",
  );
  return (
    <I18nProvider
      initialLocale={locale}
      onLocaleChange={(next) => {
        setLocale(next);
        void request("/preferences", {
          method: "PATCH",
          body: JSON.stringify({ locale: next }),
        }).catch(() => undefined);
      }}
    >
      <BoardAppInner locale={locale} setLocale={setLocale} />
    </I18nProvider>
  );
}

function BoardAppInner({
  locale,
  setLocale,
}: {
  locale: Locale;
  setLocale: (locale: Locale) => void;
}) {
  const { t, formatDate } = useI18n();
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
  // Bumped on member/invitation realtime events so an open Share
  // dialog refetches its panel (pending invitations are not carried
  // in event payloads).
  const [membersLiveVersion, setMembersLiveVersion] = useState(0);
  const [archiveColumnTarget, setArchiveColumnTarget] = useState<Column | null>(
    null,
  );
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [archivedVersion, setArchivedVersion] = useState(0);
  const [leavingCardIds, setLeavingCardIds] = useState<Set<string>>(new Set());
  const [boardMenuOpen, setBoardMenuOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [automationsOpen, setAutomationsOpen] = useState(false);
  const [automations, setAutomations] = useState<AutomationRecord[]>([]);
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
  const [collaborationOpen, setCollaborationOpen] = useState(false);
  const [collaborationTab, setCollaborationTab] =
    useState<CollaborationTab>("notifications");
  const [liveNotification, setLiveNotification] =
    useState<NotificationRecord | null>(null);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [viewMode, setViewMode] = useState<BoardViewMode>("board");
  const [searchOpen, setSearchOpen] = useState(false);
  const [portabilityOpen, setPortabilityOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [onboarding, setOnboarding] = useState<{
    dismissed: boolean;
    steps: Record<string, boolean>;
  }>({ dismissed: false, steps: {} });

  const boardRef = useRef<Board | null>(null);
  boardRef.current = board;
  const boardsRef = useRef<BoardSummary[]>([]);
  boardsRef.current = boards;
  const dragSnapshot = useRef<Board | null>(null);
  const draggingRef = useRef(false);
  const archivingIds = useRef(new Set<string>());
  // Exit-animation timers for archived cards/columns. A fast Undo (or
  // a teammate's restore) must cancel the pending removal, or the
  // timer would delete the just-restored item from local state.
  const leavingTimers = useRef(
    new Map<string, ReturnType<typeof setTimeout>>(),
  );
  const cancelLeaving = useCallback((id: string) => {
    const timer = leavingTimers.current.get(id);
    if (timer) clearTimeout(timer);
    leavingTimers.current.delete(id);
    setLeavingCardIds((current) => {
      if (!current.has(id)) return current;
      const next = new Set(current);
      next.delete(id);
      return next;
    });
    setLeavingColumnIds((current) => {
      if (!current.has(id)) return current;
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  }, []);
  const userRef = useRef<User | null>(null);
  userRef.current = user;
  const selectedCardRef = useRef<Card | null>(null);
  selectedCardRef.current = selectedCard;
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
  // Replay-on-reconnect is single-flight per board: a second
  // sync.hello while a replay runs only extends its target seq, and
  // the generation token lets a superseded replay (board switch, a
  // newer replay) abort without touching the new owner's state.
  const replayRef = useRef<{
    boardId: string;
    generation: number;
    targetSeq: number;
  } | null>(null);
  const replayGenerationRef = useRef(0);
  const eventStateRef = useRef<BoardEventState>({
    board: null,
    labels: [],
    members: [],
    boards: [],
    automations: [],
  });
  eventStateRef.current = {
    board,
    labels,
    members,
    boards,
    automations,
    currentUserId: user?.id ?? null,
  };
  const drainQueueRef = useRef<() => void>(() => undefined);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    // Touch drags start on a short long-press so a finger swipe still
    // scrolls the board/column instead of picking a card up.
    useSensor(TouchSensor, {
      activationConstraint: { delay: 220, tolerance: 8 },
    }),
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
        action ? UNDO_TOAST_MS : 4200,
      );
      return id;
    },
    [],
  );

  // Phase 3f: automation effects are never silent — whoever
  // triggered a rule gets one toast per effect explaining it.
  const pushAutomationToasts = useCallback(
    (effects: AutomationEffect[] | undefined) => {
      for (const effect of effects ?? []) pushToast(effect.message);
    },
    [pushToast],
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
        setAutomations([]);
        return null;
      }
      const [selected, boardMembers, boardLabels, boardAutomations] =
        await Promise.all([
          request<Board>(`/boards/${boardId}`),
          request<MembersPanelData>(`/boards/${boardId}/members`).then(
            (panel) => panel.members,
          ),
          request<BoardLabel[]>(`/boards/${boardId}/labels`),
          request<AutomationRecord[]>(`/boards/${boardId}/automations`).catch(
            () => [] as AutomationRecord[],
          ),
        ]);
      // A newer load started while this one was in flight; it wins.
      if (seq !== loadSeq.current) return null;
      // A snapshot older than the events already applied (e.g. a
      // resync that raced a fast archive + Undo) must not rewind
      // the board; fetch a fresh one instead.
      const appliedSeq =
        lastSeqRef.current?.boardId === boardId ? lastSeqRef.current.seq : null;
      if (
        appliedSeq !== null &&
        typeof selected.realtimeSeq === "number" &&
        selected.realtimeSeq < appliedSeq
      ) {
        resyncingRef.current = false;
        return loadBoard(boardId, options);
      }
      // The snapshot already excludes archived items (Phase 3d).
      const visible = selected;
      setBoard(visible);
      setMembers(boardMembers);
      setLabels(boardLabels);
      setAutomations(boardAutomations);
      // Snapshot sequence anchors incremental events; anything queued
      // at or below it is a duplicate, the next seq applies, and a
      // further gap triggers another resync instead of guessing.
      eventStateRef.current = {
        board: visible,
        labels: boardLabels,
        members: boardMembers,
        boards: available,
        automations: boardAutomations,
        currentUserId: userRef.current?.id ?? null,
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

  // Access revoked while we were away: leave the ghost board
  // instead of retrying forever. Shared by the snapshot resync
  // (403 on load) and the replay fetch (403 on /events).
  const leaveBoardAfterAccessLoss = useCallback(
    (boardId: string) => {
      if (boardRef.current?.id !== boardId) return;
      pushToast(t("You no longer have access to this board."));
      setInviteOpen(false);
      setSelectedCard(null);
      setFilters(EMPTY_FILTERS);
      setViewers([]);
      lastSeqRef.current = null;
      eventQueueRef.current = [];
      resyncingRef.current = false;
      replayRef.current = null;
      void loadBoard().catch(() => undefined);
    },
    [loadBoard, pushToast],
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
        void loadBoard(boardId, { realtime: true, refreshList }).catch(
          (error: unknown) => {
            resyncingRef.current = false;
            // Access revoked while we were away (the member.removed
            // event itself was missed): a snapshot now answers 403.
            // Leave the ghost board instead of retrying forever.
            if (error instanceof ApiError && error.status === 403)
              leaveBoardAfterAccessLoss(boardId);
          },
        );
      }, 200);
    },
    [leaveBoardAfterAccessLoss, loadBoard],
  );

  // ---- Incremental realtime events (Phase 2) -----------------------------
  const commitEventState = useCallback((next: BoardEventState) => {
    eventStateRef.current = next;
    setBoard(next.board);
    setLabels(next.labels);
    setMembers(next.members);
    setBoards(next.boards);
    setAutomations(next.automations);
    setSelectedCard((current) => {
      if (!current || !next.board) return current;
      return (
        next.board.columns
          .flatMap((column) => column.cards)
          .find((card) => card.id === current.id) ?? null
      );
    });
  }, []);

  // Side effects that ride along with applying an event (activity,
  // comments, checklists, panel version bumps). In replay mode the
  // state sync still happens, but stale toasts are suppressed and a
  // rich.updated does not reload per event: the caller is told via
  // the return value and reloads once at the end if any occurred.
  const captureActivity = useCallback(
    (event: SequencedBoardEvent, replay = false): boolean => {
      if (
        event.type === "card.archived" ||
        event.type === "card.restored" ||
        event.type === "card.deleted" ||
        event.type === "column.archived" ||
        event.type === "column.restored" ||
        event.type === "column.deleted"
      )
        setArchivedVersion((value) => value + 1);
      // Someone else archived/deleted the card whose dialog is open:
      // commitEventState closes it; say why instead of vanishing.
      const selected = selectedCardRef.current;
      if (
        !replay &&
        selected &&
        event.actorId &&
        event.actorId !== userRef.current?.id &&
        ((event.type === "card.archived" && event.cardId === selected.id) ||
          (event.type === "card.deleted" && event.cardId === selected.id) ||
          (event.type === "column.archived" &&
            event.cardIds.includes(selected.id)))
      )
        pushToast(
          event.type === "card.deleted"
            ? t("This card was permanently deleted by someone else.")
            : t(
                "This card was archived by someone else. Find it in Archived items.",
              ),
        );
      if (
        event.type === "member.joined" ||
        event.type === "member.updated" ||
        event.type === "member.removed" ||
        event.type === "member.left" ||
        event.type === "invitation.revoked"
      )
        setMembersLiveVersion((value) => value + 1);
      if (
        !replay &&
        event.type === "member.updated" &&
        event.member.id === userRef.current?.id &&
        event.actorId !== userRef.current?.id
      )
        pushToast(
          event.member.role === "viewer"
            ? t(
                "Your role changed to viewer — you can view and comment, but no longer edit.",
              )
            : t(
                "Your role changed to editor — you can create, edit and move cards again.",
              ),
        );
      if (event.type === "rich.updated") {
        if (!replay) scheduleReload(event.boardId);
        return true;
      }
      if (event.type === "activity.created") {
        setLiveActivity((current) =>
          current.some((entry) => entry.id === event.activity.id)
            ? current
            : [event.activity, ...current].slice(0, 100),
        );
        return false;
      }
      if (
        event.type === "comment.created" ||
        event.type === "comment.updated"
      ) {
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
              groups: checklist.groups ?? [],
              items: checklist.items,
              checklistDone: checklist.checklistDone,
              checklistTotal: checklist.checklistTotal,
              seq: checklist.seq,
              occurredAt: checklist.occurredAt,
            },
          ].slice(-100),
        );
      }
      return false;
    },
    [pushToast, scheduleReload],
  );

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

  // The one dispatch for sequenced events, shared by the live
  // socket, the drag/resync queue drain and reconnect replay, so
  // every path applies (or exits on) an event identically. Callers
  // own the sequence gate: live/drain check duplicate/gap first,
  // replay validates an unbroken chain up to the hello seq.
  // `terminal` means the board is gone for us (deleted, or we were
  // removed/left) and state was already reset; `rich` reports a
  // rich.updated so replay can reload once at the end instead of
  // per event. Terminal toasts stay even in replay: they explain
  // why the board just exited, unlike stale per-event toasts.
  const dispatchSequenced = useCallback(
    (
      event: SequencedBoardEvent,
      replay = false,
    ): { terminal: boolean; rich: boolean } => {
      if (event.type === "board.deleted") {
        pushToast(t("This board was deleted by its owner."));
        setFilters(EMPTY_FILTERS);
        lastSeqRef.current = null;
        eventQueueRef.current = [];
        resyncingRef.current = false;
        replayRef.current = null;
        void loadBoard().catch(() => undefined);
        return { terminal: true, rich: false };
      }
      if (
        (event.type === "member.removed" || event.type === "member.left") &&
        event.userId === userRef.current?.id
      ) {
        pushToast(
          event.type === "member.removed"
            ? t("You were removed from this board by its owner.")
            : t("You left this board."),
        );
        setInviteOpen(false);
        setSelectedCard(null);
        setFilters(EMPTY_FILTERS);
        setViewers([]);
        setConnected(false);
        lastSeqRef.current = null;
        eventQueueRef.current = [];
        resyncingRef.current = false;
        replayRef.current = null;
        void loadBoard().catch(() => undefined);
        return { terminal: true, rich: false };
      }
      if (event.type === "card.restored") cancelLeaving(event.card.id);
      if (event.type === "column.restored") cancelLeaving(event.column.id);
      const next = applyBoardEvent(eventStateRef.current, event);
      lastSeqRef.current = { boardId: event.boardId, seq: event.seq };
      const rich = captureActivity(event, replay);
      commitEventState(next);
      return { terminal: false, rich };
    },
    [cancelLeaving, captureActivity, commitEventState, loadBoard, pushToast],
  );

  const applySequencedEvent = useCallback(
    (event: SequencedBoardEvent) => {
      if (boardRef.current?.id !== event.boardId) return;
      if (draggingRef.current || resyncingRef.current) {
        // Never swap the board under an active drag, and never apply
        // out of order while a resync (snapshot or replay) runs.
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
      dispatchSequenced(event);
    },
    [dispatchSequenced, scheduleReload],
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
      if (dispatchSequenced(event).terminal) return;
    }
  }, [dispatchSequenced, scheduleReload]);
  drainQueueRef.current = drainEventQueue;

  // Reconnect replay: an optimisation over the snapshot resync,
  // never a replacement for it. Pages the bounded event log from
  // the last applied seq up to the sync.hello seq, validating the
  // schema, board and an unbroken seq chain for every event, and
  // applies through the same dispatch as live events (with stale
  // toasts and per-event rich reloads suppressed; one reload at
  // the end if any rich.updated was replayed). Live events queue
  // meanwhile (resyncing) and drain afterwards. Any gap, invalid
  // page or fetch error falls back to the snapshot resync; a 403
  // means access was revoked while away and exits the board.
  // Single-flight: the caller extends replayRef.targetSeq instead
  // of starting a second replay, and the generation + board +
  // anchor checks make a superseded replay abort silently without
  // clearing state its successor (or a snapshot) now owns.
  const replayMissedEvents = useCallback(
    async (boardId: string, fromSeq: number, targetSeq: number) => {
      const generation = ++replayGenerationRef.current;
      replayRef.current = { boardId, generation, targetSeq };
      resyncingRef.current = true;
      let cursor = fromSeq;
      let richUpdated = false;
      const isCurrent = () =>
        replayRef.current?.generation === generation &&
        boardRef.current?.id === boardId;
      const finish = (
        outcome: "done" | "fallback" | "access-lost" | "superseded",
      ) => {
        // A newer replay owns the refs now; touch nothing.
        if (replayRef.current?.generation !== generation) return;
        replayRef.current = null;
        if (outcome === "done") {
          resyncingRef.current = false;
          drainEventQueue();
          if (richUpdated && boardRef.current?.id === boardId)
            scheduleReload(boardId);
        } else if (outcome === "fallback") {
          // Snapshot resync takes over; resyncing stays on until
          // it anchors (scheduleReload queues behind a drag).
          resyncingRef.current = true;
          scheduleReload(boardId);
        } else if (outcome === "access-lost") {
          leaveBoardAfterAccessLoss(boardId);
        }
        // "superseded": board switch / snapshot / terminal event
        // already reset or re-anchored state; leave it alone.
      };
      try {
        while (cursor < (replayRef.current?.targetSeq ?? cursor)) {
          const page = await request<{
            events: unknown;
            hasMore?: unknown;
          }>(`/boards/${boardId}/events?afterSeq=${cursor}&limit=500`);
          if (!isCurrent()) return finish("superseded");
          // Never swap the board under a drag that started while
          // the page was in flight; the snapshot queues behind it.
          if (draggingRef.current)
            throw new Error("Replay interrupted by drag");
          const anchor = lastSeqRef.current;
          if (anchor?.boardId !== boardId || anchor.seq !== cursor) {
            // A snapshot (or board switch) re-anchored meanwhile.
            // If it already covers the hello seq we are done;
            // otherwise its owner drives the resync, not us.
            return finish(
              anchor?.boardId === boardId &&
                anchor.seq >= (replayRef.current?.targetSeq ?? cursor)
                ? "done"
                : "superseded",
            );
          }
          if (!page || !Array.isArray(page.events))
            throw new Error("Invalid replay page");
          let advanced = false;
          for (const raw of page.events) {
            if (cursor >= (replayRef.current?.targetSeq ?? cursor)) break;
            const parsed = boardEventSchema.safeParse(raw);
            if (
              !parsed.success ||
              parsed.data.boardId !== boardId ||
              parsed.data.type === "presence.snapshot" ||
              parsed.data.type === "sync.hello" ||
              parsed.data.seq !== cursor + 1
            )
              throw new Error("Replay sequence gap");
            const result = dispatchSequenced(parsed.data, true);
            richUpdated = richUpdated || result.rich;
            if (result.terminal) return finish("superseded");
            cursor = parsed.data.seq;
            advanced = true;
          }
          if (cursor >= (replayRef.current?.targetSeq ?? cursor)) break;
          // No progress, or the log ends before the hello seq
          // (pruned / best-effort insert missed): snapshot.
          if (!advanced || page.hasMore === false)
            throw new Error("Replay log incomplete");
        }
        return finish("done");
      } catch (error) {
        if (!isCurrent()) return finish("superseded");
        return finish(
          error instanceof ApiError && error.status === 403
            ? "access-lost"
            : "fallback",
        );
      }
    },
    [
      dispatchSequenced,
      drainEventQueue,
      leaveBoardAfterAccessLoss,
      scheduleReload,
    ],
  );

  // Phase 3d: archiving hits the server immediately; the Undo toast
  // simply calls restore. Closing the tab can no longer leave a
  // half-deleted board behind, and dismissing a toast changes
  // nothing on the server.
  const dismissToast = useCallback((id: number) => {
    setToasts((current) => current.filter((t) => t.id !== id));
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
            t(
              "Could not reach the service. Check your connection and try again.",
            ),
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
  // events are detected by sequence (sync.hello / gaps): reconnect
  // tries a bounded log replay first and falls back to a snapshot
  // resync on any gap or error; the common path applies in place.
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
          return (await response.json()) as { webSocketUrl: string | null };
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
            resolveWebSocketBaseUrl(webSocketUrl, window.location.href),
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
            const rawRecord = raw as {
              type?: string;
              notification?: NotificationRecord;
            };
            if (
              rawRecord.type === "notification.created" &&
              rawRecord.notification
            ) {
              setLiveNotification(rawRecord.notification);
              if (!rawRecord.notification.readAt)
                setUnreadNotifications((count) => count + 1);
              pushToast(rawRecord.notification.title);
              return;
            }
            const parsed = boardEventSchema.safeParse(raw);
            if (!parsed.success) return;
            const message = parsed.data;
            if (message.boardId !== boardId) return;
            // Stale socket for a board we already left: its hello
            // must not resync (or exit) the board now on screen.
            if (boardRef.current?.id !== boardId) return;
            if (message.type === "presence.snapshot") {
              setViewers(message.users);
              return;
            }
            if (message.type === "sync.hello") {
              const lastSeq =
                lastSeqRef.current?.boardId === boardId
                  ? lastSeqRef.current.seq
                  : null;
              if (lastSeq !== null && message.seq === lastSeq) return;
              // Missed events while disconnected. With a snapshot
              // anchor on this same board and a hello seq ahead of
              // it, replay the bounded log as an optimisation
              // (snapshot fallback on any gap/error). No anchor, a
              // hello seq behind us, an active drag, or a snapshot
              // resync already in flight keep the snapshot path.
              if (
                lastSeq !== null &&
                message.seq > lastSeq &&
                boardRef.current?.id === boardId &&
                !draggingRef.current
              ) {
                const active = replayRef.current;
                if (active?.boardId === boardId) {
                  // Single-flight: extend the running replay.
                  active.targetSeq = Math.max(active.targetSeq, message.seq);
                } else if (!resyncingRef.current) {
                  void replayMissedEvents(boardId, lastSeq, message.seq);
                } else {
                  scheduleReload(boardId);
                }
              } else if (!draggingRef.current) {
                resyncingRef.current = true;
                scheduleReload(boardId);
              } else {
                reloadQueuedFor.current = boardId;
              }
              return;
            }
            // Terminal events exit immediately, even mid-drag or
            // mid-resync, and even across a sequence gap; only a
            // duplicate is ignored. Same dispatch as replay/drain.
            if (
              message.type === "board.deleted" ||
              ((message.type === "member.removed" ||
                message.type === "member.left") &&
                message.userId === userRef.current?.id)
            ) {
              const lastSeq =
                lastSeqRef.current?.boardId === boardId
                  ? lastSeqRef.current.seq
                  : null;
              if (decideSeq(lastSeq, message.seq) === "duplicate") return;
              dispatchSequenced(message);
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
  }, [
    board?.id,
    scheduleReload,
    pushToast,
    applySequencedEvent,
    dispatchSequenced,
    replayMissedEvents,
  ]);

  useEffect(() => {
    if (!user) return;
    void request<{
      dismissed: boolean;
      steps: Record<string, boolean>;
      locale: Locale;
    }>("/preferences")
      .then((prefs) => {
        setOnboarding({ dismissed: prefs.dismissed, steps: prefs.steps });
        if (prefs.locale !== locale) setLocale(prefs.locale);
      })
      .catch(() => undefined);
    void request<{ unread: number }>("/notifications?limit=1")
      .then((page) => setUnreadNotifications(page.unread))
      .catch(() => undefined);
    // Locale is intentionally read once per signed-in user.
  }, [user?.id]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const readOnly = board?.role === "viewer";
  const filtersActive = filtersAreActive(filters);
  const visibleColumns = useMemo<Column[]>(
    () => selectVisibleColumns(board, filters, members),
    [board, filters, members],
  );
  const stats = useMemo(
    () => boardStats(board, visibleColumns, todayKey),
    [board, visibleColumns, todayKey],
  );

  async function updateCardFromView(card: Card, patch: Partial<Card>) {
    if (!board) return;
    try {
      await request(`/boards/${board.id}/cards/${card.id}`, {
        method: "PATCH",
        body: JSON.stringify({ ...patch, version: card.version }),
      });
      await loadBoard(board.id);
    } catch (error) {
      pushToast(
        error instanceof Error ? error.message : t("Could not update card"),
      );
      await loadBoard(board.id).catch(() => undefined);
    }
  }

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
    setArchivedOpen(false);
    setAutomationsOpen(false);
    lastSeqRef.current = null;
    eventQueueRef.current = [];
    resyncingRef.current = false;
    void loadBoard(id).catch((error: unknown) =>
      pushToast(
        error instanceof Error ? error.message : t("Could not load that board"),
      ),
    );
  }

  const clearSessionState = useCallback(() => {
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
    setArchiveColumnTarget(null);
    setBoardMenuOpen(false);
    setActivityOpen(false);
    setArchivedOpen(false);
    setAutomationsOpen(false);
  }, []);

  // A session that expires mid-work (refresh token gone/revoked)
  // returns to the sign-in screen with an explanation instead of a
  // board that silently fails every action.
  useEffect(() => {
    onSessionExpired(() => {
      if (!userRef.current) return;
      clearSessionState();
      pushToast(t("Your session expired. Sign in again to keep working."));
    });
    return () => onSessionExpired(null);
  }, [clearSessionState, pushToast]);

  async function logout() {
    try {
      await request("/auth/logout", {
        method: "POST",
        body: JSON.stringify({}),
      });
    } catch {
      // Local sign-out still applies if the network is gone.
    }
    clearSessionState();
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
        error instanceof Error ? error.message : t("Could not add the column"),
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
        error instanceof Error ? error.message : t("Could not rename column"),
      );
      if (boardRef.current?.id === boardId)
        await loadBoard(boardId).catch(() => undefined);
    }
  }

  // ---- Archive / restore / permanent delete (Phase 3d) ------------------
  function sortBoardColumns(columns: Column[]): Column[] {
    return [...columns]
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      .map((column) => ({
        ...column,
        cards: [...column.cards].sort(
          (a, b) => a.order - b.order || a.id.localeCompare(b.id),
        ),
      }));
  }

  async function restoreCardById(
    boardId: string,
    cardId: string,
    title: string,
  ) {
    const restored = await request<Card>(
      `/boards/${boardId}/cards/${cardId}/restore`,
      { method: "POST", body: JSON.stringify({}) },
    );
    cancelLeaving(cardId);
    if (boardRef.current?.id === boardId) {
      setBoard((current) =>
        current && current.id === boardId
          ? {
              ...current,
              columns: sortBoardColumns(
                current.columns.map((column) => ({
                  ...column,
                  cards:
                    column.id === restored.columnId
                      ? [
                          ...column.cards.filter(
                            (card) => card.id !== restored.id,
                          ),
                          restored,
                        ]
                      : column.cards.filter((card) => card.id !== restored.id),
                })),
              ),
            }
          : current,
      );
      markNewCard(restored.id);
    }
    pushToast(`Card “${title}” restored.`);
  }

  async function restoreColumnById(
    boardId: string,
    columnId: string,
    name: string,
  ) {
    const restored = await request<Column>(
      `/boards/${boardId}/columns/${columnId}/restore`,
      { method: "POST", body: JSON.stringify({}) },
    );
    cancelLeaving(columnId);
    if (boardRef.current?.id === boardId) {
      setBoard((current) =>
        current && current.id === boardId
          ? {
              ...current,
              columns: sortBoardColumns([
                ...current.columns.filter(
                  (column) => column.id !== restored.id,
                ),
                restored,
              ]),
            }
          : current,
      );
      markNewColumn(restored.id);
    }
    pushToast(`Column “${name}” restored.`);
  }

  function archiveColumn(column: Column) {
    if (!board || archivingIds.current.has(column.id)) return;
    const boardId = board.id;
    archivingIds.current.add(column.id);
    setArchiveColumnTarget(null);
    if (
      selectedCard &&
      column.cards.some((card) => card.id === selectedCard.id)
    )
      setSelectedCard(null);
    setLeavingColumnIds((current) => new Set(current).add(column.id));
    // Collapse with the Phase 1 animation while the archive request
    // runs; the server state is already final either way.
    leavingTimers.current.set(
      column.id,
      setTimeout(() => {
        leavingTimers.current.delete(column.id);
        setBoard((current) =>
          current && current.id === boardId
            ? {
                ...current,
                columns: current.columns.filter(
                  (item) => item.id !== column.id,
                ),
              }
            : current,
        );
        setLeavingColumnIds((current) => {
          const next = new Set(current);
          next.delete(column.id);
          return next;
        });
      }, 320),
    );
    void request(`/boards/${boardId}/columns/${column.id}/archive`, {
      method: "POST",
      body: JSON.stringify({}),
    })
      .then(() => {
        pushToast(
          `Column “${column.name}” archived${
            column.cards.length
              ? ` with ${column.cards.length} card${column.cards.length === 1 ? "" : "s"}`
              : ""
          }.`,
          {
            label: t("Undo"),
            run: () =>
              void restoreColumnById(boardId, column.id, column.name).catch(
                () => {
                  pushToast(
                    t("Could not restore the column. Board refreshed."),
                  );
                  if (boardRef.current?.id === boardId)
                    void loadBoard(boardId).catch(() => undefined);
                },
              ),
          },
        );
      })
      .catch((error: unknown) => {
        pushToast(
          error instanceof Error
            ? error.message
            : t("Could not archive the column. Board refreshed."),
        );
        if (boardRef.current?.id === boardId)
          void loadBoard(boardId).catch(() => undefined);
      })
      .finally(() => archivingIds.current.delete(column.id));
  }

  async function createCard(column: Column, title: string) {
    if (!board) return;
    const boardId = board.id;
    try {
      const created = await request<
        Card & { automations?: AutomationEffect[] }
      >(`/boards/${boardId}/cards`, {
        method: "POST",
        body: JSON.stringify({ title, columnId: column.id, labels: [] }),
      });
      setBoard((current) =>
        current && current.id === boardId
          ? {
              ...current,
              columns: current.columns.map((item) =>
                // An entered-column rule may already have moved (or
                // archived) the new card; place it where it landed.
                item.id === (created.columnId ?? column.id) &&
                !created.archivedAt &&
                !item.cards.some((card) => card.id === created.id)
                  ? { ...item, cards: [...item.cards, created] }
                  : item,
              ),
            }
          : current,
      );
      markNewCard(created.id);
      pushAutomationToasts(created.automations);
      if (filtersActive && !created.automations?.length)
        pushToast(t("Card added. It may be hidden by the active filters."));
    } catch (error) {
      pushToast(
        error instanceof Error ? error.message : t("Could not add the card"),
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
    startDate: string | null;
    priority: "none" | "low" | "medium" | "high" | "urgent";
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
      pushToast(t("Card saved."));
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setCardError(
          t(
            "This card changed elsewhere while you were editing. Close and reopen it to see the latest version.",
          ),
        );
        void loadBoard(boardId).catch(() => undefined);
      } else {
        setCardError(
          error instanceof Error ? error.message : t("Could not save card"),
        );
      }
    } finally {
      setSavingCard(false);
    }
  }

  function archiveCard(card: Card) {
    if (!board || archivingIds.current.has(card.id)) return;
    const boardId = board.id;
    archivingIds.current.add(card.id);
    setSelectedCard(null);
    setLeavingCardIds((current) => new Set(current).add(card.id));
    leavingTimers.current.set(
      card.id,
      setTimeout(() => {
        leavingTimers.current.delete(card.id);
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
        setLeavingCardIds((current) => {
          const next = new Set(current);
          next.delete(card.id);
          return next;
        });
      }, 220),
    );
    void request(`/boards/${boardId}/cards/${card.id}/archive`, {
      method: "POST",
      body: JSON.stringify({}),
    })
      .then(() => {
        pushToast(`Card “${card.title}” archived.`, {
          label: t("Undo"),
          run: () =>
            void restoreCardById(boardId, card.id, card.title).catch(() => {
              pushToast(t("Could not restore the card. Board refreshed."));
              if (boardRef.current?.id === boardId)
                void loadBoard(boardId).catch(() => undefined);
            }),
        });
      })
      .catch((error: unknown) => {
        pushToast(
          error instanceof Error
            ? error.message
            : t("Could not archive the card. Board refreshed."),
        );
        if (boardRef.current?.id === boardId)
          void loadBoard(boardId).catch(() => undefined);
      })
      .finally(() => archivingIds.current.delete(card.id));
  }

  async function deleteArchivedCard(card: { id: string; title: string }) {
    if (!board) return;
    await request(`/boards/${board.id}/cards/${card.id}`, {
      method: "DELETE",
    });
    pushToast(`Card “${card.title}” permanently deleted.`);
  }

  async function deleteArchivedColumn(column: { id: string; name: string }) {
    if (!board) return;
    await request(`/boards/${board.id}/columns/${column.id}`, {
      method: "DELETE",
    });
    pushToast(`Column “${column.name}” permanently deleted.`);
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
            ? t("Someone else moved things first. Board refreshed.")
            : t("Column move could not be saved. Board refreshed."),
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
      const updated = await request<
        Card & { automations?: AutomationEffect[] }
      >(`/boards/${current.id}/cards/${moved.id}/move`, {
        method: "PATCH",
        body: JSON.stringify({
          columnId: target.id,
          version: moved.version,
          afterCardId: previous?.id ?? null,
          beforeCardId: previous ? null : (next?.id ?? null),
        }),
      });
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
          ? t("Someone else moved that card first. Board refreshed.")
          : t("Move could not be saved. Board refreshed."),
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

  const todayLabel = formatDate(new Date(), {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).toUpperCase();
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
            onOpenArchived={() => setArchivedOpen(true)}
            onOpenAutomations={() => setAutomationsOpen(true)}
            onOpenNotifications={() => {
              setCollaborationTab("notifications");
              setCollaborationOpen(true);
            }}
            onOpenMyTasks={() => {
              setCollaborationTab("my-tasks");
              setCollaborationOpen(true);
            }}
            onOpenPalette={() => setPaletteOpen(true)}
            onOpenTemplates={() => setTemplatesOpen(true)}
            unreadNotifications={unreadNotifications}
            locale={locale}
            onLocaleChange={setLocale}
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
                  {t("No boards yet")}{" "}
                </h1>
                <p className="mt-2 text-sm leading-relaxed text-muted">
                  {t(
                    "Create your first board and give your work a place to flow.",
                  )}{" "}
                </p>
                <button
                  type="button"
                  className="btn btn-primary mt-6"
                  onClick={() => setBoardDialog("create")}
                >
                  <Plus size={15} aria-hidden="true" />{" "}
                  {t("Create a board")}{" "}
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
              <OnboardingCard
                steps={onboarding.steps}
                dismissed={onboarding.dismissed}
                onStep={(step, done) => {
                  const steps = { ...onboarding.steps, [step]: done };
                  setOnboarding((current) => ({ ...current, steps }));
                  void request("/preferences", {
                    method: "PATCH",
                    body: JSON.stringify({ onboardingSteps: { [step]: done } }),
                  }).catch(() => undefined);
                }}
                onDismiss={() => {
                  setOnboarding((current) => ({ ...current, dismissed: true }));
                  void request("/preferences", {
                    method: "PATCH",
                    body: JSON.stringify({ onboardingDismissed: true }),
                  }).catch(() => undefined);
                }}
              />
              <div
                className="flex gap-2 px-4 pt-4 sm:px-6"
                role="tablist"
                aria-label={t("Board view")}
              >
                {(
                  [
                    "board",
                    "calendar",
                    "table",
                    "timeline",
                    "swimlanes",
                  ] as const
                ).map((mode) => (
                  <button
                    key={mode}
                    role="tab"
                    aria-selected={viewMode === mode}
                    className={`btn ${viewMode === mode ? "btn-primary" : "btn-soft"}`}
                    onClick={() => setViewMode(mode)}
                  >
                    {t(
                      mode === "board"
                        ? "Board"
                        : mode === "calendar"
                          ? "Calendar"
                          : mode === "table"
                            ? "Table"
                            : mode === "timeline"
                              ? "Timeline"
                              : "Swimlanes",
                    )}
                  </button>
                ))}
                <button
                  className="btn btn-soft ml-auto"
                  onClick={() => setAnalyticsOpen(true)}
                >
                  {t("Analytics")}
                </button>
                <button
                  className="btn btn-soft"
                  onClick={() => setSearchOpen(true)}
                >
                  {t("Search all boards")}
                </button>
              </div>
              {viewMode === "calendar" ? (
                <CalendarView
                  columns={visibleColumns}
                  onOpenCard={(card) => {
                    setCardError("");
                    setSelectedCard(card);
                  }}
                  onDueDate={(card, dueDate) =>
                    void updateCardFromView(card, { dueDate })
                  }
                />
              ) : viewMode === "timeline" ? (
                <TimelineView
                  columns={visibleColumns}
                  members={members}
                  onOpenCard={(card) => {
                    setCardError("");
                    setSelectedCard(card);
                  }}
                />
              ) : viewMode === "swimlanes" ? (
                <SwimlanesView
                  columns={visibleColumns}
                  members={members}
                  onOpenCard={(card) => {
                    setCardError("");
                    setSelectedCard(card);
                  }}
                />
              ) : viewMode === "table" ? (
                <TableView
                  columns={visibleColumns}
                  customFields={board.customFields ?? []}
                  onCustomValue={async (card, fieldId, value) => {
                    await request(
                      `/boards/${board.id}/cards/${card.id}/custom-fields/${fieldId}`,
                      { method: "PUT", body: JSON.stringify({ value }) },
                    );
                    await loadBoard(board.id);
                  }}
                  members={members}
                  labels={labels}
                  readOnly={readOnly}
                  onOpenCard={(card) => {
                    setCardError("");
                    setSelectedCard(card);
                  }}
                  onUpdateCard={(card, patch) =>
                    void updateCardFromView(card, patch)
                  }
                />
              ) : (
                <>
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
                            dragDisabled={
                              filtersActive || movingIds.has(column.id)
                            }
                            filtersActive={filtersActive}
                            movingIds={movingIds}
                            isNew={column.id === newColumnId}
                            isLeaving={leavingColumnIds.has(column.id)}
                            newCardId={newCardId}
                            leavingCardIds={leavingCardIds}
                            onOpenCard={(card) => {
                              setCardError("");
                              setSelectedCard(card);
                            }}
                            onArchiveCard={archiveCard}
                            onCreateCard={createCard}
                            onRename={renameColumn}
                            onWipLimit={async (column, wipLimit) => {
                              if (!board) return;
                              await request(
                                `/boards/${board.id}/columns/${column.id}`,
                                {
                                  method: "PATCH",
                                  body: JSON.stringify({
                                    wipLimit,
                                    version: column.version,
                                  }),
                                },
                              );
                              await loadBoard(board.id);
                              pushToast(
                                wipLimit
                                  ? `WIP limit set to ${wipLimit}.`
                                  : "WIP limit removed.",
                              );
                            }}
                            onArchiveRequest={setArchiveColumnTarget}
                            onLoadMoreCards={async (column) => {
                              if (!board) return;
                              const last = column.cards.at(-1);
                              const page = await request<{
                                items: Card[];
                                nextAfterOrder: number | null;
                              }>(
                                `/boards/${board.id}/cards?columnId=${column.id}&limit=200${last ? `&afterOrder=${last.order}` : ""}`,
                              );
                              setBoard((current) =>
                                current
                                  ? {
                                      ...current,
                                      columns: current.columns.map((item) =>
                                        item.id === column.id
                                          ? {
                                              ...item,
                                              cards: [
                                                ...item.cards,
                                                ...page.items.filter(
                                                  (card) =>
                                                    !item.cards.some(
                                                      (c) => c.id === card.id,
                                                    ),
                                                ),
                                              ],
                                              hasMoreCards:
                                                page.nextAfterOrder !== null,
                                            }
                                          : item,
                                      ),
                                    }
                                  : current,
                              );
                            }}
                            automationCount={
                              automations.filter(
                                (rule) =>
                                  rule.enabled &&
                                  automationReferences(rule).columnIds.includes(
                                    column.id,
                                  ),
                              ).length
                            }
                          />
                        ))}
                      </SortableContext>
                      {!readOnly && <GhostColumn onCreate={createColumn} />}
                      {board.columns.length === 0 && (
                        <p className="w-64 shrink-0 pt-2 text-sm leading-relaxed text-muted sm:max-w-xs">
                          {t(
                            "This board has no columns yet. Add the first one with the framed box — “To do”, “Doing”, “Done” is a classic start.",
                          )}{" "}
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
                            {activeColumn.cards.length} {t("cards")}{" "}
                          </p>
                        </div>
                      ) : null}
                    </DragOverlay>
                  </DndContext>
                </>
              )}
              <footer className="px-4 pb-5 text-xs text-muted sm:px-6">
                {t("Showing")} {stats.visible} {t("of")} {stats.total}{" "}
                {t("cards · Changes save automatically")}{" "}
              </footer>
            </>
          )}
        </section>
      </main>

      <ArchivedPanel
        boardId={board?.id ?? null}
        boardName={board?.name ?? ""}
        open={archivedOpen && board !== null}
        readOnly={readOnly}
        labels={labels}
        liveVersion={archivedVersion}
        onClose={() => setArchivedOpen(false)}
        onRestoreCard={async (card) => {
          if (board) await restoreCardById(board.id, card.id, card.title);
        }}
        onRestoreColumn={async (column) => {
          if (board) await restoreColumnById(board.id, column.id, column.name);
        }}
        onDeleteCard={deleteArchivedCard}
        onDeleteColumn={deleteArchivedColumn}
      />
      <ActivityPanel
        boardId={board?.id ?? null}
        boardName={board?.name ?? ""}
        open={activityOpen && board !== null}
        liveEntries={liveActivity}
        onClose={() => setActivityOpen(false)}
      />
      <AutomationsPanel
        boardId={board?.id ?? null}
        boardName={board?.name ?? ""}
        open={automationsOpen && board !== null}
        readOnly={readOnly}
        columns={board?.columns ?? []}
        labels={labels}
        members={members}
        automations={automations}
        onClose={() => setAutomationsOpen(false)}
        onAutomationsChange={setAutomations}
        onToast={pushToast}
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
        columns={board?.columns ?? []}
        customFields={board?.customFields ?? []}
        onRichChanged={() => board && void loadBoard(board.id)}
        open={selectedCard !== null}
        readOnly={readOnly}
        saving={savingCard}
        error={cardError}
        onClose={() => setSelectedCard(null)}
        onSave={saveCard}
        onCreateLabel={createLabel}
        onArchive={selectedCard ? () => archiveCard(selectedCard) : undefined}
        onCommentCount={updateCommentCount}
        onChecklistProgress={updateChecklistProgress}
        onAutomations={pushAutomationToasts}
      />
      <NewBoardDialog
        open={boardDialog === "create"}
        onCancel={() => setBoardDialog(null)}
        onSubmit={async (input) => {
          const created = await request<BoardSummary>("/boards", {
            method: "POST",
            body: JSON.stringify(input),
          });
          setBoardDialog(null);
          setFilters(EMPTY_FILTERS);
          setViewers([]);
          // Land on the board that was just created, template and all.
          await loadBoard(created.id);
          pushToast(`Board “${input.name}” created.`);
        }}
      />
      <TextDialog
        open={boardDialog === "rename"}
        title={t("Rename board")}
        label={t("Board name")}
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
        title={t("Delete this board?")}
        message={`“${board?.name}” and all its columns and cards will be permanently deleted for everyone. This cannot be undone.`}
        confirmLabel={t("Delete board")}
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
        open={archiveColumnTarget !== null}
        title={`${t("Archive “")} ${archiveColumnTarget?.name}”?`}
        message={
          archiveColumnTarget?.cards.length
            ? `This column and its ${archiveColumnTarget.cards.length} card${archiveColumnTarget.cards.length === 1 ? "" : "s"} will leave the board and wait in Archived items, ready to restore exactly as they are.`
            : "This empty column will leave the board and wait in Archived items, ready to restore."
        }
        confirmLabel={t("Archive column")}
        tone="primary"
        onCancel={() => setArchiveColumnTarget(null)}
        onConfirm={() => {
          if (archiveColumnTarget) archiveColumn(archiveColumnTarget);
        }}
      />
      <ShareDialog
        open={inviteOpen && board !== null}
        boardId={board?.id ?? null}
        boardName={board?.name ?? ""}
        currentUser={user}
        currentRole={board?.role ?? "viewer"}
        liveMembers={members}
        viewers={viewers}
        liveVersion={membersLiveVersion}
        onClose={() => setInviteOpen(false)}
        onInvite={async (email, role) => {
          if (!board) return;
          const result = await request<{ inviteUrl: string }>(
            `/boards/${board.id}/invites`,
            {
              method: "POST",
              body: JSON.stringify({ email, role }),
            },
          );
          try {
            await navigator.clipboard.writeText(result.inviteUrl);
            pushToast(`Invite link for ${email} copied to your clipboard.`);
          } catch {
            pushToast(`Invite created for ${email}: ${result.inviteUrl}`);
          }
        }}
        onMembersChange={setMembers}
        onLeave={async () => {
          if (!board) return;
          const boardName = board.name;
          await request(`/boards/${board.id}/members/leave`, {
            method: "POST",
            body: JSON.stringify({}),
          });
          setInviteOpen(false);
          setSelectedCard(null);
          setFilters(EMPTY_FILTERS);
          setViewers([]);
          lastSeqRef.current = null;
          eventQueueRef.current = [];
          resyncingRef.current = false;
          pushToast(`You left “${boardName}”.`);
          await loadBoard().catch(() => undefined);
        }}
        onToast={pushToast}
      />
      <CollaborationPanel
        open={collaborationOpen}
        tab={collaborationTab}
        onTabChange={setCollaborationTab}
        onClose={() => setCollaborationOpen(false)}
        liveNotification={liveNotification}
        onOpenTask={async (task: MyTask) => {
          setCollaborationOpen(false);
          if (boardRef.current?.id !== task.boardId)
            await loadBoard(task.boardId);
          const card = boardRef.current?.columns
            .flatMap((column) => column.cards)
            .find((item) => item.id === task.id);
          if (card) setSelectedCard(card);
        }}
      />
      <TemplatesPanel
        open={templatesOpen}
        board={board}
        selectedCardId={selectedCard?.id ?? null}
        onClose={() => setTemplatesOpen(false)}
        onBoardCreated={(boardId) => void loadBoard(boardId)}
        onChanged={() => board && void loadBoard(board.id)}
      />
      <AnalyticsPanel
        board={board}
        members={members}
        open={analyticsOpen}
        onClose={() => setAnalyticsOpen(false)}
      />
      <SettingsPanel
        open={settingsOpen}
        board={board}
        onClose={() => setSettingsOpen(false)}
      />
      <PortabilityPanel
        open={portabilityOpen}
        board={board}
        onClose={() => setPortabilityOpen(false)}
        onImported={(id) => void loadBoard(id)}
      />
      <GlobalSearch
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onOpen={async (result) => {
          setSearchOpen(false);
          if (boardRef.current?.id !== result.boardId)
            await loadBoard(result.boardId);
          const card = boardRef.current?.columns
            .flatMap((c) => c.cards)
            .find((c) => c.id === result.id);
          if (card) setSelectedCard(card);
        }}
      />
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        commands={[
          {
            id: "new-board",
            label: t("New board"),
            run: () => setBoardDialog("create"),
          },
          {
            id: "notifications",
            label: t("Notifications"),
            run: () => {
              setCollaborationTab("notifications");
              setCollaborationOpen(true);
            },
          },
          {
            id: "my-tasks",
            label: t("My tasks"),
            run: () => {
              setCollaborationTab("my-tasks");
              setCollaborationOpen(true);
            },
          },
          {
            id: "activity",
            label: t("Activity"),
            run: () => setActivityOpen(true),
          },
          {
            id: "archived",
            label: t("Archived"),
            run: () => setArchivedOpen(true),
          },
          {
            id: "search",
            label: t("Search all boards"),
            run: () => setSearchOpen(true),
          },
          {
            id: "calendar",
            label: t("Calendar"),
            run: () => setViewMode("calendar"),
          },
          { id: "table", label: t("Table"), run: () => setViewMode("table") },
          {
            id: "timeline",
            label: t("Timeline"),
            run: () => setViewMode("timeline"),
          },
          {
            id: "swimlanes",
            label: t("Swimlanes"),
            run: () => setViewMode("swimlanes"),
          },
          {
            id: "analytics",
            label: t("Analytics"),
            run: () => setAnalyticsOpen(true),
          },
          {
            id: "settings",
            label: t("Settings"),
            run: () => setSettingsOpen(true),
          },
          {
            id: "portability",
            label: t("Export / import"),
            run: () => setPortabilityOpen(true),
          },
          {
            id: "templates",
            label: t("Templates"),
            run: () => setTemplatesOpen(true),
          },
          {
            id: "automations",
            label: t("Automations"),
            run: () => setAutomationsOpen(true),
          },
          { id: "theme", label: t("Toggle color theme"), run: toggleTheme },
          {
            id: "language",
            label: locale === "es" ? "English" : "Español",
            run: () => setLocale(locale === "es" ? "en" : "es"),
          },
          ...(board?.columns[0] && !readOnly
            ? [
                {
                  id: "new-card",
                  label: t("Create a card"),
                  hint: board.columns[0].name,
                  run: () => {
                    const column = board.columns[0];
                    if (column) void createCard(column, t("Create a card"));
                  },
                },
              ]
            : []),
          ...boards.map((item) => ({
            id: `board-${item.id}`,
            label: item.name,
            hint: t("Boards"),
            run: () => selectBoard(item.id),
          })),
        ]}
      />
      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
