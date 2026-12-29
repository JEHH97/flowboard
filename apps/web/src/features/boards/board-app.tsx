"use client";

import { useState } from "react";
import { DndContext, DragOverlay, closestCorners } from "@dnd-kit/core";
import {
  SortableContext,
  horizontalListSortingStrategy,
} from "@dnd-kit/sortable";
import { automationReferences, type MyTask } from "@flowboard/shared";
import { LayoutDashboard, Plus } from "lucide-react";
import CardDetailsDialog from "../cards/components/card-details-dialog";
import { request } from "../../shared/lib/board-api";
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
import { useBoardActions } from "./actions/use-board-actions";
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
import {} from "./store/board-store";
import CollaborationPanel, {
  CommandPalette,
  OnboardingCard,
} from "../notifications/components/collaboration-panel";
import { I18nProvider, useI18n, type Locale } from "../../shared/lib/i18n";
import type { BoardSummary, Card, User } from "../../shared/lib/board-types";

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
    user,
    boards,
    board,
    setBoard,
    members,
    setMembers,
    labels,
    viewers,
    setViewers,
    connected,
    dark,
    toasts,
    filters,
    setFilters,
    selectedCard,
    setSelectedCard,
    savingCard,
    cardError,
    setCardError,
    activeCard,
    setActiveCard,
    activeColumn,
    setActiveColumn,
    newColumnId,
    newCardId,
    leavingColumnIds,
    movingIds,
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
  } = realtime;

  const actions = useBoardActions(session, realtime, t, locale, setLocale);
  const {
    updateCardFromView,
    afterAuth,
    selectBoard,
    logout,
    createColumn,
    renameColumn,
    restoreCardById,
    restoreColumnById,
    archiveColumn,
    createCard,
    saveCard,
    archiveCard,
    deleteArchivedCard,
    deleteArchivedColumn,
    createLabel,
    onDragStart,
    onDragOver,
    onDragEnd,
    dismissToast,
    toggleTheme,
    visibleColumns,
    stats,
    readOnly,
    filtersActive,
  } = actions;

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
