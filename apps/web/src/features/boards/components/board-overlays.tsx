"use client";

import type { MyTask } from "@flowboard/shared";
import CardDetailsDialog from "../../cards/components/card-details-dialog";
import { request } from "../../../shared/lib/board-api";
import { ConfirmDialog, TextDialog } from "../../../shared/ui/dialogs";
import ShareDialog from "../../members/components/share-dialog";
import NewBoardDialog from "./new-board-dialog";
import ActivityPanel from "../../activity/components/activity-panel";
import AutomationsPanel from "../../automations/components/automations-panel";
import ArchivedPanel from "../../archive/components/archived-panel";
import { EMPTY_FILTERS } from "../state/use-board-session";
import Toasts from "../../../shared/ui/toasts";
import TemplatesPanel from "../../templates/components/templates-panel";
import GlobalSearch from "../../search/components/global-search";
import PortabilityPanel from "../../portability/components/portability-panel";
import SettingsPanel from "../../settings/components/settings-panel";
import AnalyticsPanel from "../../analytics/components/analytics-panel";
import CollaborationPanel, {
  CommandPalette,
} from "../../notifications/components/collaboration-panel";
import { useI18n } from "../../../shared/lib/i18n";
import type { BoardSummary } from "../../../shared/lib/board-types";
import type { BoardViewProps } from "./board-view-props";

/**
 * Everything that floats over the board: panels (archive, activity,
 * automations, collaboration, templates, analytics, settings,
 * portability), dialogs (card, board, share, confirm), search,
 * command palette and toasts. Pure move out of the orchestrator JSX.
 */
export default function BoardOverlays({
  session,
  actions,
  realtime,
  user,
  locale,
  setLocale,
}: BoardViewProps) {
  const { t } = useI18n();
  const {
    boards,
    board,
    members,
    setMembers,
    labels,
    viewers,
    setViewers,
    toasts,
    setFilters,
    selectedCard,
    setSelectedCard,
    savingCard,
    cardError,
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
    paletteOpen,
    setPaletteOpen,
    templatesOpen,
    setTemplatesOpen,
    setViewMode,
    searchOpen,
    setSearchOpen,
    portabilityOpen,
    setPortabilityOpen,
    settingsOpen,
    setSettingsOpen,
    analyticsOpen,
    setAnalyticsOpen,
    boardRef,
    lastSeqRef,
    eventQueueRef,
    resyncingRef,
    pushToast,
    pushAutomationToasts,
  } = session;
  const {
    selectBoard,
    restoreCardById,
    restoreColumnById,
    archiveColumn,
    createCard,
    saveCard,
    archiveCard,
    deleteArchivedCard,
    deleteArchivedColumn,
    createLabel,
    dismissToast,
    toggleTheme,
    readOnly,
  } = actions;
  const { loadBoard, updateCommentCount, updateChecklistProgress } = realtime;
  return (
    <>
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
    </>
  );
}
