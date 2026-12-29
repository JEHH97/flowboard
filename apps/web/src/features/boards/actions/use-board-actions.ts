"use client";

import { useCallback, useEffect, useMemo } from "react";
import type {} from "@dnd-kit/core";
import type { AutomationEffect } from "@flowboard/shared";
import {
  ApiError,
  onSessionExpired,
  request,
} from "../../../shared/lib/board-api";
import type { Locale, useI18n } from "../../../shared/lib/i18n";
import type {
  BoardLabel,
  Card,
  Column,
  User,
} from "../../../shared/lib/board-types";
import {
  boardStats,
  filtersAreActive,
  selectVisibleColumns,
} from "../store/board-store";
import { EMPTY_FILTERS, type BoardSession } from "../state/use-board-session";
import type { BoardRealtime } from "../realtime/use-board-realtime";
import { useBoardDrag } from "./use-board-drag";

/**
 * Every user action on the board: session bootstrap/expiry, board
 * selection, column/card CRUD, archive/restore/delete with Undo,
 * labels and drag-and-drop, plus the derived visible columns/stats.
 * Pure move out of the board orchestrator; handlers are plain
 * functions recreated per render exactly as before.
 */
export function useBoardActions(
  session: BoardSession,
  realtime: BoardRealtime,
  t: ReturnType<typeof useI18n>["t"],
  locale: Locale,
  setLocale: (locale: Locale) => void,
) {
  const {
    setBooting,
    user,
    setUser,
    setBoards,
    board,
    setBoard,
    members,
    setMembers,
    setLabels,
    setViewers,
    setConnected,
    setDark,
    setToasts,
    filters,
    setFilters,
    selectedCard,
    setSelectedCard,
    setSavingCard,
    setCardError,
    setNewColumnId,
    setNewCardId,
    setLeavingColumnIds,
    todayKey,
    setBoardDialog,
    setInviteOpen,
    setArchiveColumnTarget,
    setArchivedOpen,
    setLeavingCardIds,
    setBoardMenuOpen,
    setActivityOpen,
    setAutomationsOpen,
    setUnreadNotifications,
    setPaletteOpen,
    setOnboarding,
    boardRef,
    archivingIds,
    leavingTimers,
    cancelLeaving,
    userRef,
    boardScrollRef,
    lastSeqRef,
    eventQueueRef,
    resyncingRef,
    pushToast,
    pushAutomationToasts,
  } = session;
  const { loadBoard } = realtime;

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
    // Demo preferences are shared server-side; never apply another
    // visitor's locale/onboarding (language stays in localStorage).
    if (user.isDemo) {
      void request<{ unread: number }>("/notifications?limit=1")
        .then((page) => setUnreadNotifications(page.unread))
        .catch(() => undefined);
      return;
    }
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
      1800,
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
  return {
    updateCardFromView,
    afterAuth,
    selectBoard,
    logout,
    markNewColumn,
    markNewCard,
    createColumn,
    renameColumn,
    sortBoardColumns,
    restoreCardById,
    restoreColumnById,
    archiveColumn,
    createCard,
    saveCard,
    archiveCard,
    deleteArchivedCard,
    deleteArchivedColumn,
    createLabel,
    ...useBoardDrag(session, realtime, t),
    dismissToast,
    toggleTheme,
    visibleColumns,
    stats,
    clearSessionState,
    readOnly,
    filtersActive,
  };
}

export type BoardActions = ReturnType<typeof useBoardActions>;
