import { afterEach, describe, expect, it, vi } from "vitest";
import "../../../../__tests__/test-browser-apis";
import { keepNoticesAbove, noticeLift } from "../notice-clearance";

let letGo: (() => void) | undefined;

/** Buttons at the foot of a window 1200 wide and 800 high, from `left` to `right`. */
function footFrom([left, right]: readonly [number, number]): void {
  vi.stubGlobal("innerWidth", 1200);
  vi.stubGlobal("innerHeight", 800);
  const foot = document.createElement("div");
  vi.spyOn(foot, "getBoundingClientRect").mockReturnValue(
    new DOMRect(left, 700, right - left, 60),
  );
  letGo = keepNoticesAbove(foot);
}

afterEach(() => {
  letGo?.();
  vi.unstubAllGlobals();
});

describe("how far the notices are lifted", () => {
  it.each([
    { anchor: "bottom-right", over: [820, 1000], beside: [200, 820] },
    { anchor: "bottom-center", over: [300, 430], beside: [780, 1100] },
    { anchor: "bottom-left", over: [300, 500], beside: [380, 1100] },
  ] as const)(
    "over buttons they would lie on at $anchor, and not for those beside",
    ({ anchor, over, beside }) => {
      footFrom(over);
      expect(noticeLift(anchor)).toBe(108);
      letGo?.();

      footFrom(beside);
      expect(noticeLift(anchor)).toBeNull();
    },
  );

  it("not at all at the top of the window", () => {
    footFrom([0, 1200]);
    expect(noticeLift("top-right")).toBeNull();
  });
});
