"use client";

import { useEffect } from "react";
import {
  boardEventSchema,
  type NotificationRecord,
  type SequencedBoardEvent,
} from "@flowboard/shared";
import { request } from "../../../shared/lib/board-api";
import {
  resolveWebSocketBaseUrl,
  resolveWebSocketFallbackBaseUrl,
} from "../../../shared/lib/runtime-config";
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
    setLiveStatus,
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

    const scheduleReconnect = () => {
      if (cancelled) return;
      setConnected(false);
      setLiveStatus("reconnecting");
      const delay = Math.min(1000 * 2 ** attempt, 15000);
      attempt += 1;
      reconnectTimer = setTimeout(connect, delay);
    };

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
          // Same-origin first: the web tier proxies the upgrade, so
          // a phone that loaded the page over the LAN can always
          // reach realtime. The direct :4000 fallback only exists
          // for `next dev` (no custom server). The ticket is
          // single-use but only consumed once it reaches the API,
          // so a failed upgrade attempt may reuse it.
          const bases = [
            resolveWebSocketBaseUrl(webSocketUrl, window.location.href),
            resolveWebSocketFallbackBaseUrl(webSocketUrl, window.location.href),
          ].filter(
            (base, index, all): base is string =>
              Boolean(base) && all.indexOf(base) === index,
          );
          const tryBase = (index: number) => {
            if (cancelled) return;
            if (index >= bases.length) {
              scheduleReconnect();
              return;
            }
            const socketUrl = new URL(
              `/boards/${boardId}/live?ticket=${encodeURIComponent(ticket)}`,
              bases[index],
            );
            if (socketUrl.protocol === "https:") socketUrl.protocol = "wss:";
            else if (socketUrl.protocol === "http:") socketUrl.protocol = "ws:";
            const connection = new WebSocket(socketUrl);
            socket = connection;
            let opened = false;
            // A firewalled port can hang the handshake forever
            // (the iPhone "Connecting" bug): bound every attempt.
            const openTimer = setTimeout(() => {
              if (!opened) connection.close();
            }, 7000);
            connection.onopen = () => {
              opened = true;
              clearTimeout(openTimer);
              attempt = 0;
              setConnected(true);
              setLiveStatus("live");
              // No blind reload on reconnect: sync.hello carries
              // the board sequence and only a mismatch resyncs.
            };
            connection.onclose = () => {
              clearTimeout(openTimer);
              if (cancelled) return;
              if (!opened) {
                tryBase(index + 1);
                return;
              }
              setViewers([]);
              scheduleReconnect();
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
          };
          tryBase(0);
        })
        .catch(scheduleReconnect);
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
