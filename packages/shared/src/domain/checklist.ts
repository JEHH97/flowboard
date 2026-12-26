/**
 * Checklist progress, shared by the card face, the dialog header and
 * tests so every surface rounds and labels completion identically.
 */
export interface ChecklistProgress {
  done: number;
  total: number;
  /** 0-100, rounded; 0 when the checklist is empty. */
  percent: number;
  complete: boolean;
}

export function checklistProgress(
  items: readonly { done: boolean }[],
): ChecklistProgress {
  const total = items.length;
  const done = items.filter((item) => item.done).length;
  return {
    done,
    total,
    percent: total === 0 ? 0 : Math.round((done / total) * 100),
    complete: total > 0 && done === total,
  };
}

export function progressFromCounts(
  done: number,
  total: number,
): ChecklistProgress {
  const safeTotal = Math.max(0, total);
  const safeDone = Math.min(Math.max(0, done), safeTotal);
  return {
    done: safeDone,
    total: safeTotal,
    percent: safeTotal === 0 ? 0 : Math.round((safeDone / safeTotal) * 100),
    complete: safeTotal > 0 && safeDone === safeTotal,
  };
}
