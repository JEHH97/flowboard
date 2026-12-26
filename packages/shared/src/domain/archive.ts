/**
 * Restore placement (Phase 3d).
 *
 * Archived cards/columns keep their fractional order, so restoring
 * normally drops them back into their exact original slot. The one
 * collision: while archived, a newer sibling can land on the very
 * same order value (appending after the archived item's slot was
 * vacated reuses max + 1024). The restored item then slips in right
 * after the colliding sibling at the fractional midpoint; if that
 * gap is exhausted, the caller rebalances the whole active list to
 * even 1024 steps with the restored item inserted at `index`.
 */
export const RESTORE_MIN_GAP = 1e-6;

export interface RestorePlacement {
  /** Order to store for the restored item (ignored on rebalance). */
  order: number;
  /** Position among active siblings when rebalancing. */
  index: number;
  /** True when the gap is exhausted and siblings must be respaced. */
  rebalance: boolean;
}

export function restorePlacement(
  activeOrders: readonly number[],
  originalOrder: number,
): RestorePlacement {
  const sorted = [...activeOrders].sort((a, b) => a - b);
  const collides = sorted.some((order) => order === originalOrder);
  if (!collides) {
    const index = sorted.filter((order) => order < originalOrder).length;
    return { order: originalOrder, index, rebalance: false };
  }
  // Sit immediately after every sibling sharing the original order.
  const index = sorted.filter((order) => order <= originalOrder).length;
  const next = sorted[index];
  if (next === undefined)
    return { order: originalOrder + 1024, index, rebalance: false };
  if (next - originalOrder < RESTORE_MIN_GAP * 2)
    return { order: originalOrder, index, rebalance: true };
  return {
    order: originalOrder + (next - originalOrder) / 2,
    index,
    rebalance: false,
  };
}
