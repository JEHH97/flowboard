"use client";

import type {
  DragEndEvent,
  DragOverEvent,
  DragStartEvent,
} from "@dnd-kit/core";
import { arrayMove } from "@dnd-kit/sortable";
import type { AutomationEffect } from "@flowboard/shared";
import { ApiError, request } from "../../../shared/lib/board-api";
import type { useI18n } from "../../../shared/lib/i18n";
import type { Card, Column } from "../../../shared/lib/board-types";
import type { BoardSession } from "../state/use-board-session";
import type { BoardRealtime } from "../realtime/use-board-realtime";

/**
 * Drag-and-drop for cards and columns: optimistic local reorder,
 * server move with version check, automation toasts, and the
 * post-drag queue drain / queued reload. Pure move out of the
 * actions hook; handlers are recreated per render as before.
 */
export function useBoardDrag(
  session: BoardSession,
  realtime: BoardRealtime,
  t: ReturnType<typeof useI18n>["t"],
) {
  const {
    setBoard,
    setActiveCard,
    setActiveColumn,
    setMovingIds,
    boardRef,
    dragSnapshot,
    draggingRef,
    reloadQueuedFor,
    resyncingRef,
    pushToast,
  } = session;
  const { loadBoard, drainEventQueue, scheduleReload } = realtime;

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

  return { onDragStart, onDragOver, onDragEnd };
}
