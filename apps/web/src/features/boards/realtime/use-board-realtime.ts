"use client";

import { useCallback, useEffect } from "react";
import {
  boardEventSchema,
  type AutomationRecord,
  type NotificationRecord,
  type SequencedBoardEvent,
} from "@flowboard/shared";
import { ApiError, request } from "../../../shared/lib/board-api";
import type { useI18n } from "../../../shared/lib/i18n";
import { resolveWebSocketBaseUrl } from "../../../shared/lib/runtime-config";
import {
  applyBoardEvent,
  decideSeq,
  type BoardEventState,
} from "../../../shared/lib/realtime-events";
import { runBoardReplay } from "../../../shared/lib/board-replay";
import type {
  Board,
  BoardLabel,
  BoardSummary,
  MembersPanelData,
} from "../../../shared/lib/board-types";
import { EMPTY_FILTERS, type BoardSession } from "../state/use-board-session";

/**
 * Snapshot loading plus the incremental realtime pipeline: sequenced
 * event dispatch, the drag/resync queue, reconnect replay with
 * snapshot fallback, and the live socket with presence. Pure move
 * out of the board orchestrator; callback identities and effect
 * dependencies are exactly what board-app had, so socket reconnect
 * behaviour is unchanged.
 */
export function useBoardRealtime(
  session: BoardSession,
  t: ReturnType<typeof useI18n>["t"],
) {
  const {
    setBoards,
    board,
    setBoard,
    setMembers,
    setLabels,
    setViewers,
    setConnected,
    setFilters,
    setSelectedCard,
    setInviteOpen,
    setMembersLiveVersion,
    setArchivedVersion,
    setAutomations,
    setLiveActivity,
    setLiveComments,
    setLiveChecklists,
    setLiveNotification,
    setUnreadNotifications,
    boardRef,
    boardsRef,
    draggingRef,
    cancelLeaving,
    userRef,
    selectedCardRef,
    loadSeq,
    reloadTimer,
    reloadQueuedFor,
    lastSeqRef,
    eventQueueRef,
    resyncingRef,
    replayRef,
    replayGenerationRef,
    eventStateRef,
    drainQueueRef,
    pushToast,
  } = session;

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

  // Reconnect replay: the paging/validation loop lives in
  // shared/lib/board-replay (unit-tested); this wrapper owns the
  // single-flight refs and what each outcome means for the UI.
  // Live events queue meanwhile (resyncing) and drain afterwards.
  const replayMissedEvents = useCallback(
    async (boardId: string, fromSeq: number, targetSeq: number) => {
      const generation = ++replayGenerationRef.current;
      replayRef.current = { boardId, generation, targetSeq };
      resyncingRef.current = true;
      const { outcome, richUpdated } = await runBoardReplay({
        boardId,
        fromSeq,
        getTargetSeq: () => replayRef.current?.targetSeq ?? fromSeq,
        fetchPage: (afterSeq) =>
          request(`/boards/${boardId}/events?afterSeq=${afterSeq}&limit=500`),
        dispatch: (event) => dispatchSequenced(event, true),
        isCurrent: () =>
          replayRef.current?.generation === generation &&
          boardRef.current?.id === boardId,
        isDragging: () => draggingRef.current,
        getAnchor: () => lastSeqRef.current,
        isAccessLost: (error) =>
          error instanceof ApiError && error.status === 403,
      });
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
    },
    [
      dispatchSequenced,
      drainEventQueue,
      leaveBoardAfterAccessLoss,
      scheduleReload,
    ],
  );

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

  return {
    loadBoard,
    scheduleReload,
    updateCommentCount,
    updateChecklistProgress,
    drainEventQueue,
  };
}

export type BoardRealtime = ReturnType<typeof useBoardRealtime>;
