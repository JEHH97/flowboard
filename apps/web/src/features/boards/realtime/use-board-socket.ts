"use client";

import { useEffect } from "react";
import {
  boardEventSchema,
  type NotificationRecord,
  type SequencedBoardEvent,
} from "@flowboard/shared";
import { request } from "../../../shared/lib/board-api";
import { resolveWebSocketBaseUrl } from "../../../shared/lib/runtime-config";
import { decideSeq } from "../../../shared/lib/realtime-events";
import type { BoardSession } from "../state/use-board-session";

/** The dispatch surface the socket drives, owned by useBoardRealtime. */
export interface BoardSocketHandlers {
  scheduleReload: (boardId: string, refreshList?: boolean) => void;
  dispatchSequenced: (
    event: SequencedBoardEvent,
    replay?: boolean,
  ) => { terminal: boolean; rich: boolean };
  applySequencedEvent: (event: SequencedBoardEvent) => void;
  replayMissedEvents: (
    boardId: string,
    fromSeq: number,
    targetSeq: number,
  ) => Promise<void>;
}

/**
 * Live socket lifecycle: ticket + connect, presence, sync.hello
 * gap detection (replay first, snapshot fallback), terminal-event
 * exit and reconnect backoff. Pure move out of the realtime hook;
 * effect dependencies are exactly what board-app had.
 */
export function useBoardSocket(
  session: BoardSession,
  handlers: BoardSocketHandlers,
) {
  const {
    board,
    setViewers,
    setConnected,
    setLiveNotification,
    setUnreadNotifications,
    boardRef,
    draggingRef,
    resyncingRef,
    replayRef,
    lastSeqRef,
    reloadQueuedFor,
    userRef,
    pushToast,
  } = session;
  const {
    scheduleReload,
    dispatchSequenced,
    applySequencedEvent,
    replayMissedEvents,
  } = handlers;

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
}
