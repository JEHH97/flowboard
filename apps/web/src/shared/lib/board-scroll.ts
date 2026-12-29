/**
 * Board scroll ergonomics, as pure decisions the canvas applies:
 *
 * - The physical wheel scrolls vertically: the column under the
 *   cursor. It must never be converted into horizontal board
 *   scrolling (Chrome does that for horizontal-only scrollers, and
 *   an overscroll-contained column body used to swallow it whole).
 * - Horizontal movement is deliberate: drag-panning the board
 *   background, Shift+wheel, or a trackpad's horizontal delta.
 */

export type WheelAction =
  | { type: "horizontal"; amount: number }
  | { type: "vertical"; amount: number }
  | { type: "ignore" };

/** Normalize line/page wheel deltas to pixels. */
export function wheelPixels(
  delta: number,
  deltaMode: number,
  pageSize: number,
): number {
  if (deltaMode === 1) return delta * 16;
  if (deltaMode === 2) return delta * pageSize;
  return delta;
}

export function wheelAction(event: {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  shiftKey: boolean;
  ctrlKey: boolean;
  pageSize: number;
}): WheelAction {
  // Ctrl+wheel is browser zoom; never hijack it.
  if (event.ctrlKey) return { type: "ignore" };
  const dx = wheelPixels(event.deltaX, event.deltaMode, event.pageSize);
  const dy = wheelPixels(event.deltaY, event.deltaMode, event.pageSize);
  if (event.shiftKey) {
    const amount = dy !== 0 ? dy : dx;
    return amount === 0 ? { type: "ignore" } : { type: "horizontal", amount };
  }
  // Trackpads report a real horizontal delta; honour it. A plain
  // vertical wheel stays vertical even over the board background.
  if (Math.abs(dx) > Math.abs(dy)) return { type: "horizontal", amount: dx };
  if (dy === 0) return { type: "ignore" };
  return { type: "vertical", amount: dy };
}

/** Can this scroll box still move in the wheel's direction? */
export function canScrollVertically(
  box: { scrollTop: number; clientHeight: number; scrollHeight: number },
  amount: number,
): boolean {
  if (amount > 0)
    return box.scrollTop + box.clientHeight < box.scrollHeight - 1;
  if (amount < 0) return box.scrollTop > 0;
  return false;
}

/**
 * Drag-pan activation: a mostly-horizontal drag past a small
 * threshold. Below it the gesture is still a click (opening a
 * card, renaming a column, pressing a button).
 */
export function panActivation(
  dx: number,
  dy: number,
): "pan" | "cancel" | "wait" {
  if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return "wait";
  return Math.abs(dx) >= Math.abs(dy) ? "pan" : "cancel";
}
