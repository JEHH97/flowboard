"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import {
  canScrollVertically,
  panActivation,
  wheelAction,
} from "../../../shared/lib/board-scroll";

/**
 * Wheel + drag-pan behaviour for the board surface.
 *
 * Wheel: vertical scrolls the column under the cursor (native
 * scrolling when the pointer is over the column body, forwarded
 * when it is over the column header/footer); the board itself
 * never converts a vertical wheel into horizontal movement.
 * Shift+wheel and trackpad horizontal deltas scroll the board
 * sideways. Dialogs and menus keep their own scrolling because
 * they render in portals outside this element.
 *
 * Pan: dragging the board background (or empty column space) with
 * the mouse moves the board horizontally. Cards, buttons and
 * inputs are excluded, so card/column drag-and-drop, clicks and
 * text selection keep working; a click after a real pan is
 * suppressed so the drop point does not also open something.
 */
export function useBoardScroll(
  boardRef: RefObject<HTMLDivElement | null>,
  active: boolean,
) {
  const [panning, setPanning] = useState(false);
  const panRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startLeft: number;
    active: boolean;
    cancelled: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);

  useEffect(() => {
    const board = boardRef.current;
    if (!board || !active) return;
    const onWheel = (event: WheelEvent) => {
      const action = wheelAction({
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        shiftKey: event.shiftKey,
        ctrlKey: event.ctrlKey,
        pageSize: board.clientHeight,
      });
      if (action.type === "ignore") return;
      if (action.type === "horizontal") {
        event.preventDefault();
        board.scrollLeft += action.amount;
        return;
      }
      // Vertical: the column under the cursor owns it.
      const target = event.target as HTMLElement;
      const body = target.closest<HTMLElement>("[data-column-body]");
      if (body) {
        // Native column scrolling when it can still move; at its
        // boundary, swallow the wheel instead of letting the
        // browser turn it into horizontal board movement.
        if (!canScrollVertically(body, action.amount)) event.preventDefault();
        return;
      }
      const column = target.closest<HTMLElement>("[data-column]");
      const columnBody =
        column?.querySelector<HTMLElement>("[data-column-body]");
      event.preventDefault();
      if (columnBody) columnBody.scrollTop += action.amount;
      // Over board background/gaps there is nothing vertical to
      // scroll; preventing the default is what stops the wheel
      // from sliding the board sideways.
    };
    board.addEventListener("wheel", onWheel, { passive: false });
    return () => board.removeEventListener("wheel", onWheel);
  }, [active, boardRef]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (
      target.closest(
        'article, button, input, textarea, select, a, [role="menu"], [contenteditable="true"]',
      )
    )
      return;
    const board = boardRef.current;
    if (!board) return;
    panRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startLeft: board.scrollLeft,
      active: false,
      cancelled: false,
    };
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    const board = boardRef.current;
    if (!pan || !board || pan.pointerId !== event.pointerId || pan.cancelled)
      return;
    const dx = event.clientX - pan.startX;
    const dy = event.clientY - pan.startY;
    if (!pan.active) {
      const decision = panActivation(dx, dy);
      if (decision === "wait") return;
      if (decision === "cancel") {
        pan.cancelled = true;
        return;
      }
      pan.active = true;
      setPanning(true);
      board.setPointerCapture(event.pointerId);
    }
    event.preventDefault();
    board.scrollLeft = pan.startLeft - dx;
  };

  const endPan = (event: React.PointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    if (pan.active) {
      suppressClickRef.current = true;
      setPanning(false);
    }
    panRef.current = null;
  };

  const onClickCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!suppressClickRef.current) return;
    suppressClickRef.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  return {
    panning,
    panHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: endPan,
      onPointerCancel: endPan,
      onClickCapture,
    },
  };
}
