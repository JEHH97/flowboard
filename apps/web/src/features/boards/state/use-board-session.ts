"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import type {
  ActivityEntry,
  AutomationEffect,
  AutomationRecord,
  NotificationRecord,
  SequencedBoardEvent,
} from "@flowboard/shared";
import type { LiveChecklistEvent } from "../../checklists";
import type { LiveCommentEvent } from "../../comments";
import type { BoardEventState } from "../../../shared/lib/realtime-events";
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
} from "../../../shared/lib/board-types";
import type { BoardViewMode } from "../store/board-store";
import type { CollaborationTab } from "../../notifications";

export const EMPTY_FILTERS: Filters = {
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

/**
 * All board-session state in one hook: server snapshots (board,
 * members, labels, automations), UI state (panels, dialogs, filters,
 * drag), realtime bookkeeping refs and toasts. The realtime and
 * actions hooks and the view consume this object; the orchestrator
 * (board-app) only wires them together. Setters and refs are stable,
 * so callbacks that depend on them keep their identity.
 */
export function useBoardSession() {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [board, setBoard] = useState<Board | null>(null);
  const [members, setMembers] = useState<BoardMember[]>([]);
  const [labels, setLabels] = useState<BoardLabel[]>([]);
  const [viewers, setViewers] = useState<Viewer[]>([]);
  const [connected, setConnected] = useState(false);
  const [liveStatus, setLiveStatus] = useState<
    "connecting" | "live" | "reconnecting"
  >("connecting");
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

  return {
    booting,
    setBooting,
    user,
    setUser,
    boards,
    setBoards,
    board,
    setBoard,
    members,
    setMembers,
    labels,
    setLabels,
    viewers,
    setViewers,
    connected,
    setConnected,
    liveStatus,
    setLiveStatus,
    dark,
    setDark,
    toasts,
    setToasts,
    filters,
    setFilters,
    selectedCard,
    setSelectedCard,
    savingCard,
    setSavingCard,
    cardError,
    setCardError,
    activeCard,
    setActiveCard,
    activeColumn,
    setActiveColumn,
    newColumnId,
    setNewColumnId,
    newCardId,
    setNewCardId,
    leavingColumnIds,
    setLeavingColumnIds,
    movingIds,
    setMovingIds,
    todayKey,
    setTodayKey,
    boardDialog,
    setBoardDialog,
    inviteOpen,
    setInviteOpen,
    membersLiveVersion,
    setMembersLiveVersion,
    archiveColumnTarget,
    setArchiveColumnTarget,
    archivedOpen,
    setArchivedOpen,
    archivedVersion,
    setArchivedVersion,
    leavingCardIds,
    setLeavingCardIds,
    boardMenuOpen,
    setBoardMenuOpen,
    activityOpen,
    setActivityOpen,
    automationsOpen,
    setAutomationsOpen,
    automations,
    setAutomations,
    liveActivity,
    setLiveActivity,
    liveComments,
    setLiveComments,
    liveChecklists,
    setLiveChecklists,
    collaborationOpen,
    setCollaborationOpen,
    collaborationTab,
    setCollaborationTab,
    liveNotification,
    setLiveNotification,
    unreadNotifications,
    setUnreadNotifications,
    paletteOpen,
    setPaletteOpen,
    templatesOpen,
    setTemplatesOpen,
    viewMode,
    setViewMode,
    searchOpen,
    setSearchOpen,
    portabilityOpen,
    setPortabilityOpen,
    settingsOpen,
    setSettingsOpen,
    analyticsOpen,
    setAnalyticsOpen,
    onboarding,
    setOnboarding,
    boardRef,
    boardsRef,
    dragSnapshot,
    draggingRef,
    archivingIds,
    leavingTimers,
    cancelLeaving,
    userRef,
    selectedCardRef,
    loadSeq,
    reloadTimer,
    reloadQueuedFor,
    boardScrollRef,
    toastId,
    lastSeqRef,
    eventQueueRef,
    resyncingRef,
    replayRef,
    replayGenerationRef,
    eventStateRef,
    drainQueueRef,
    sensors,
    pushToast,
    pushAutomationToasts,
  };
}

export type BoardSession = ReturnType<typeof useBoardSession>;
