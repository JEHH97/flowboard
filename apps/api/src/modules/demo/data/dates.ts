/**
 * Due dates are stored at 18:00 UTC on the target calendar day: the UTC date
 * matches the offset (so overdue/today logic agrees) while the local date
 * still matches for the Americas and Europe.
 */
export function demoDueDate(now: Date, offsetDays: number | null): Date | null {
  if (offsetDays === null) return null;
  // "Today" is the demo's home calendar day, not the UTC day: in the
  // evening in Mexico City UTC has already rolled over, and seeding
  // from the UTC date would shift every due date a day late (the
  // board would show 2 due today / 1 overdue instead of 3 / 3).
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Mexico_City",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: string) =>
    Number(parts.find((entry) => entry.type === type)?.value);
  return new Date(
    Date.UTC(
      part("year"),
      part("month") - 1,
      part("day") + offsetDays,
      // Midday UTC keeps the viewer's local calendar date aligned with the
      // intended offset across the widest range of timezones.
      12,
    ),
  );
}
