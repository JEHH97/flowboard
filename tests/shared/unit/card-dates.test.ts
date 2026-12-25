import { describe, expect, it } from "vitest";
import { isOverdue, toDateInputValue } from "@shared/domain/card-dates";

describe("card due dates", () => {
  // Local-calendar semantics: construct dates in local time so the test
  // means the same thing in every timezone the suite runs in.
  const today = new Date(2026, 2, 20, 12, 0, 0);

  it("marks only earlier local calendar dates as overdue", () => {
    expect(isOverdue(new Date(2026, 2, 19, 23, 59, 59), today)).toBe(true);
    expect(isOverdue(new Date(2026, 2, 20, 0, 0, 0), today)).toBe(false);
    expect(isOverdue(new Date(2026, 2, 20, 23, 59, 59), today)).toBe(false);
    expect(isOverdue(new Date(2026, 2, 21, 0, 0, 0), today)).toBe(false);
  });

  it("does not flip to overdue in the local evening of the due day", () => {
    const evening = new Date(2026, 2, 20, 23, 30, 0);
    expect(isOverdue(new Date(2026, 2, 20, 23, 59, 59), evening)).toBe(false);
    const afterMidnight = new Date(2026, 2, 21, 0, 1, 0);
    expect(isOverdue(new Date(2026, 2, 20, 23, 59, 59), afterMidnight)).toBe(
      true,
    );
  });

  it("handles missing or invalid values and formats date inputs locally", () => {
    expect(isOverdue(null, today)).toBe(false);
    expect(isOverdue("not-a-date", today)).toBe(false);
    expect(toDateInputValue(new Date(2026, 2, 21, 0, 30))).toBe("2026-03-21");
    expect(toDateInputValue(new Date(2026, 2, 21, 23, 30))).toBe("2026-03-21");
    expect(toDateInputValue(null)).toBe("");
  });
});
