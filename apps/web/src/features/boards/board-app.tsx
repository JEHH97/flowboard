"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  DndContext,
  DragOverlay,
  closestCorners,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
} from "@dnd-kit/sortable";
import {
  automationReferences,
  type AutomationEffect,
  type MyTask,
} from "@flowboard/shared";
import { LayoutDashboard, Plus } from "lucide-react";
import CardDetailsDialog from "../cards/components/card-details-dialog";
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
import { EMPTY_FILTERS, useBoardSession } from "./state/use-board-session";
import { useBoardRealtime } from "./realtime/use-board-realtime";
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
} from "./store/board-store";
import CollaborationPanel, {
  CommandPalette,
  OnboardingCard,
} from "../notifications/components/collaboration-panel";
import { I18nProvider, useI18n, type Locale } from "../../shared/lib/i18n";
import type {
  BoardLabel,
  BoardSummary,
  Card,
  Column,
  User,
} from "../../shared/lib/board-types";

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
  const session = useBoardSession();
  const {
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
    boardDialog,
    setBoardDialog,
    inviteOpen,
    setInviteOpen,
    membersLiveVersion,
    archiveColumnTarget,
    setArchiveColumnTarget,
    archivedOpen,
    setArchivedOpen,
    archivedVersion,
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
    liveComments,
    liveChecklists,
    collaborationOpen,
    setCollaborationOpen,
    collaborationTab,
    setCollaborationTab,
    liveNotification,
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
    dragSnapshot,
    draggingRef,
    archivingIds,
    leavingTimers,
    cancelLeaving,
    userRef,
    reloadQueuedFor,
    boardScrollRef,
    lastSeqRef,
    eventQueueRef,
    resyncingRef,
    sensors,
    pushToast,
    pushAutomationToasts,
  } = session;

  const realtime = useBoardRealtime(session, t);
  const {
    loadBoard,
    scheduleReload,
    updateCommentCount,
    updateChecklistProgress,
    drainEventQueue,
  } = realtime;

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
        title={`${t("Archive")} “${archiveColumnTarget?.name}”?`}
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
