"use client";

import { DndContext, DragOverlay, closestCorners } from "@dnd-kit/core";
import {
  SortableContext,
  horizontalListSortingStrategy,
} from "@dnd-kit/sortable";
import { automationReferences } from "@flowboard/shared";
import { LayoutDashboard, Plus } from "lucide-react";
import { request } from "../../../shared/lib/board-api";
import { CardFace } from "../../cards";
import { BoardColumn } from "../../columns";
import { useEffect, useState } from "react";
import { BoardHeading, Sidebar, TopBar } from "./chrome";
import { BoardMenu } from "./board-menu";
import { useBoardScroll } from "./use-board-scroll";
import { EMPTY_FILTERS } from "../state/use-board-session";
import { GhostColumn } from "../../columns";
import { CalendarView } from "../../views";
import { TableView } from "../../views";
import { TimelineView, SwimlanesView } from "../../views";
import { OnboardingCard } from "../../notifications";
import { useI18n } from "../../../shared/lib/i18n";
import type { Card, User } from "../../../shared/lib/board-types";
import type { BoardViewProps } from "./board-view-props";

/**
 * The board surface: sidebar, top bar, heading, alternate views
 * (calendar/timeline/swimlanes/table) and the drag-and-drop board
 * itself. Pure move out of the orchestrator JSX.
 */
export default function BoardCanvas({
  session,
  actions,
  realtime,
  user,
  locale,
  setLocale,
}: BoardViewProps) {
  const { t, formatDate } = useI18n();
  const {
    boards,
    board,
    setBoard,
    members,
    labels,
    viewers,
    connected,
    liveStatus,
    dark,
    filters,
    setFilters,
    setSelectedCard,
    setCardError,
    activeCard,
    setActiveCard,
    activeColumn,
    setActiveColumn,
    newColumnId,
    newCardId,
    leavingColumnIds,
    movingIds,
    setBoardDialog,
    setInviteOpen,
    setArchiveColumnTarget,
    setArchivedOpen,
    leavingCardIds,
    setActivityOpen,
    setAutomationsOpen,
    automations,
    setCollaborationOpen,
    setCollaborationTab,
    unreadNotifications,
    setTemplatesOpen,
    viewMode,
    setViewMode,
    setSearchOpen,
    setPaletteOpen,
    setAnalyticsOpen,
    setSettingsOpen,
    setPortabilityOpen,
    setUser,
    onboarding,
    setOnboarding,
    boardRef,
    dragSnapshot,
    draggingRef,
    reloadQueuedFor,
    boardScrollRef,
    sensors,
    pushToast,
  } = session;
  const {
    updateCardFromView,
    selectBoard,
    logout,
    createColumn,
    renameColumn,
    createCard,
    archiveCard,
    onDragStart,
    onDragOver,
    onDragEnd,
    toggleTheme,
    visibleColumns,
    stats,
    readOnly,
    filtersActive,
  } = actions;
  const { loadBoard, scheduleReload } = realtime;
  const todayLabel = formatDate(new Date(), {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).toUpperCase();
  const [filtersOpen, setFiltersOpen] = useState(false);
  // A new board starts at its first column: never inherit the
  // horizontal scroll position of the previous board.
  const boardId = board?.id;
  useEffect(() => {
    boardScrollRef.current?.scrollTo({ left: 0 });
  }, [boardId, boardScrollRef]);
  const { panning, panHandlers } = useBoardScroll(
    boardScrollRef,
    viewMode === "board" && Boolean(board),
  );
  // Presence carries the name from socket join; override our own entry
  // so a profile rename reflects immediately without reconnecting.
  const activeViewers = (
    viewers.length
      ? viewers
      : [{ userId: user.id, displayName: user.displayName }]
  ).map((viewer) =>
    viewer.userId === user.id
      ? { ...viewer, displayName: user.displayName }
      : viewer,
  );

  const userMenu = {
    onOpenMyTasks: () => {
      setCollaborationTab("my-tasks");
      setCollaborationOpen(true);
    },
    onOpenSettings: () => setSettingsOpen(true),
    onUserChange: (updated: User) => {
      setUser(updated);
      if (board) void loadBoard(board.id);
    },
    onLogout: () => void logout(),
    locale,
    onLocaleChange: setLocale,
    dark,
    onToggleTheme: toggleTheme,
  };

  return (
    <main className="app-shell flex overflow-hidden bg-bg text-ink">
      <Sidebar
        boards={boards}
        board={board}
        user={user}
        onSelectBoard={selectBoard}
        onNewBoard={() => setBoardDialog("create")}
        onOpenMyTasks={userMenu.onOpenMyTasks}
        userMenu={userMenu}
      />
      <section className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col">
        <TopBar
          boards={boards}
          board={board}
          user={user}
          connected={connected}
          liveStatus={liveStatus}
          activeViewers={activeViewers}
          dark={dark}
          onSelectBoard={selectBoard}
          onNewBoard={() => setBoardDialog("create")}
          onInvite={() => setInviteOpen(true)}
          onOpenNotifications={() => {
            setCollaborationTab("notifications");
            setCollaborationOpen(true);
          }}
          onOpenSearch={() => setSearchOpen(true)}
          unreadNotifications={unreadNotifications}
          onToggleTheme={toggleTheme}
          userMenu={userMenu}
        />
        {user.authEmailEnabled && !user.emailVerified && !user.isDemo && (
          <div
            className="flex flex-wrap items-center gap-2 border-b border-line bg-accent-soft px-4 py-2 text-sm"
            role="status"
          >
            <span className="font-medium">
              {t(
                "Verify your email to accept invitations and create API tokens, webhooks or invitations.",
              )}
            </span>
            <button
              type="button"
              className="btn btn-soft"
              onClick={() =>
                void request("/auth/resend-verification", {
                  method: "POST",
                  body: JSON.stringify({ email: user.email, locale }),
                })
              }
            >
              {t("Resend email")}
            </button>
          </div>
        )}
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
                <Plus size={15} aria-hidden="true" /> {t("Create a board")}{" "}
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
              filtersOpen={filtersOpen}
              onFiltersChange={setFilters}
              onClearFilters={() => setFilters(EMPTY_FILTERS)}
            />
            <OnboardingCard
              steps={onboarding.steps}
              dismissed={onboarding.dismissed}
              onStep={(step, done) => {
                const steps = { ...onboarding.steps, [step]: done };
                setOnboarding((current) => ({ ...current, steps }));
                if (user.isDemo) return;
                void request("/preferences", {
                  method: "PATCH",
                  body: JSON.stringify({ onboardingSteps: { [step]: done } }),
                }).catch(() => undefined);
              }}
              onDismiss={() => {
                setOnboarding((current) => ({ ...current, dismissed: true }));
                if (user.isDemo) return;
                void request("/preferences", {
                  method: "PATCH",
                  body: JSON.stringify({ onboardingDismissed: true }),
                }).catch(() => undefined);
              }}
            />
            <div className="view-row flex shrink-0 flex-nowrap items-center gap-1.5 px-3 pt-2.5 sm:gap-2 sm:px-6 lg:pt-4">
              <div
                className="scrollbar-thin flex min-w-0 flex-1 gap-1 overflow-x-auto rounded-full bg-muted-surface p-1 ring-1 ring-line sm:flex-none"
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
                    className={`min-h-10 shrink-0 rounded-full px-1.5 py-1.5 text-xs max-[380px]:px-1 max-[380px]:text-[11px] font-semibold transition min-[430px]:px-2.5 min-[430px]:text-[13px] sm:px-3.5 sm:text-sm ${
                      viewMode === mode
                        ? "bg-surface text-ink shadow-sm ring-1 ring-line"
                        : "text-muted hover:text-ink"
                    }`}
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
              </div>
              <BoardMenu
                board={board}
                filtersOpen={filtersOpen || filtersActive}
                onToggleFilters={() => setFiltersOpen((value) => !value)}
                onOpenAnalytics={() => setAnalyticsOpen(true)}
                onOpenSearch={() => setSearchOpen(true)}
                onOpenCommandPalette={() => setPaletteOpen(true)}
                onOpenMembers={() => setInviteOpen(true)}
                onOpenActivity={() => setActivityOpen(true)}
                onOpenMyTasks={() => {
                  setCollaborationTab("my-tasks");
                  setCollaborationOpen(true);
                }}
                onOpenAutomations={() => setAutomationsOpen(true)}
                onOpenTemplates={() => setTemplatesOpen(true)}
                onOpenArchived={() => setArchivedOpen(true)}
                onOpenPortability={() => setPortabilityOpen(true)}
                onOpenSettings={() => setSettingsOpen(true)}
                onRenameBoard={() => setBoardDialog("rename")}
                onDeleteBoard={() => setBoardDialog("delete")}
              />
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
                    data-panning={panning || undefined}
                    {...panHandlers}
                    className={`board-scroll scrollbar-thin flex min-h-0 flex-1 items-start gap-4 overflow-x-auto overflow-y-hidden px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:pt-5 sm:pb-[max(1.25rem,env(safe-area-inset-bottom))] ${board.columns.length === 0 ? "flex-col sm:flex-row" : ""}`}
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
                      <p className="order-first w-full max-w-sm shrink-0 pt-2 text-sm leading-relaxed text-muted sm:order-none sm:w-64">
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
            <footer className="board-footer hidden shrink-0 px-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] text-xs text-muted sm:block sm:px-6">
              {t("Showing")} {stats.visible} {t("of")} {stats.total}{" "}
              {t("cards · Changes save automatically")}{" "}
            </footer>
          </>
        )}
      </section>
    </main>
  );
}
