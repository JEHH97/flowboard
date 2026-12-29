import { describe, expect, it } from "vitest";
import {
  canScrollVertically,
  panActivation,
  wheelAction,
} from "@web/shared/lib/board-scroll";

const wheel = (over: Partial<Parameters<typeof wheelAction>[0]> = {}) =>
  wheelAction({
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    shiftKey: false,
    ctrlKey: false,
    pageSize: 800,
    ...over,
  });

describe("board wheel ergonomics", () => {
  it("a plain physical wheel is always vertical", () => {
    expect(wheel({ deltaY: 120 })).toEqual({
      type: "vertical",
      amount: 120,
    });
    expect(wheel({ deltaY: -120 })).toEqual({
      type: "vertical",
      amount: -120,
    });
  });

  it("shift+wheel moves the board horizontally", () => {
    expect(wheel({ deltaY: 120, shiftKey: true })).toEqual({
      type: "horizontal",
      amount: 120,
    });
  });

  it("a trackpad horizontal delta stays horizontal", () => {
    expect(wheel({ deltaX: 90, deltaY: 10 })).toEqual({
      type: "horizontal",
      amount: 90,
    });
    // Mostly-vertical trackpad movement is still vertical.
    expect(wheel({ deltaX: 10, deltaY: 90 })).toEqual({
      type: "vertical",
      amount: 90,
    });
  });

  it("ctrl+wheel (zoom) is never hijacked", () => {
    expect(wheel({ deltaY: 120, ctrlKey: true })).toEqual({
      type: "ignore",
    });
  });

  it("line-mode deltas are normalized to pixels", () => {
    expect(wheel({ deltaY: 3, deltaMode: 1 })).toEqual({
      type: "vertical",
      amount: 48,
    });
  });
});

describe("column scroll boundaries", () => {
  const box = { scrollTop: 100, clientHeight: 400, scrollHeight: 1000 };
  it("scrolls while there is room in the wheel direction", () => {
    expect(canScrollVertically(box, 120)).toBe(true);
    expect(canScrollVertically(box, -120)).toBe(true);
  });
  it("stops at both ends instead of chaining sideways", () => {
    expect(canScrollVertically({ ...box, scrollTop: 600 }, 120)).toBe(false);
    expect(canScrollVertically({ ...box, scrollTop: 0 }, -120)).toBe(false);
    expect(
      canScrollVertically(
        { scrollTop: 0, clientHeight: 400, scrollHeight: 400 },
        120,
      ),
    ).toBe(false);
  });
});

describe("drag-pan activation", () => {
  it("waits below the click threshold", () => {
    expect(panActivation(2, 1)).toBe("wait");
    expect(panActivation(-4, 0)).toBe("wait");
  });
  it("pans on a mostly-horizontal drag", () => {
    expect(panActivation(40, 6)).toBe("pan");
    expect(panActivation(-40, -20)).toBe("pan");
  });
  it("cancels on a mostly-vertical drag", () => {
    expect(panActivation(6, 40)).toBe("cancel");
  });
});
