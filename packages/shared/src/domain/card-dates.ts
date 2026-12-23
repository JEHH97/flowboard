/**
 * Due dates are calendar dates in the viewer's timezone: a card due
 * "today" stays due today until local midnight, wherever the viewer is.
 * Comparing UTC calendar days made cards flip to overdue at 18:00 in
 * UTC-6 (and a day early in UTC+14).
 */
function localCalendarDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function isOverdue(
  dueDate: string | Date | null | undefined,
  today = new Date(),
): boolean {
  if (!dueDate) return false;
  const due = dueDate instanceof Date ? dueDate : new Date(dueDate);
  if (Number.isNaN(due.getTime())) return false;
  return localCalendarDay(due) < localCalendarDay(today);
}

export function toDateInputValue(
  dueDate: string | Date | null | undefined,
): string {
  if (!dueDate) return "";
  const date = dueDate instanceof Date ? dueDate : new Date(dueDate);
  return Number.isNaN(date.getTime()) ? "" : localCalendarDay(date);
}
