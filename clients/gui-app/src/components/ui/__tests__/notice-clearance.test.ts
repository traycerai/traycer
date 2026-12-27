import { afterEach, describe, expect, it, vi } from "vitest";
import "../../../../__tests__/test-browser-apis";
import {
  keepNoticesAbove,
  keepNoticesBelow,
  subscribeNoticeLift,
  noticeLift,
  noticeTop,
  leftCornerFree,
} from "../notice-clearance";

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
      expect(noticeLift(anchor, 75)).toBe(108);
      letGo?.();

      footFrom(beside);
      expect(noticeLift(anchor, 75)).toBeNull();
    },
  );

  it("releases a resting chat’s space and restores it without a resize", async () => {
    vi.stubGlobal("innerWidth", 900);
    vi.stubGlobal("innerHeight", 420);
    const record = document.createElement("div");
    record.dataset.hostedTileInstanceId = "chat";
    const composer = document.createElement("div");
    record.append(composer);
    const measure = vi
      .spyOn(composer, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 216, 900, 204));
    letGo = keepNoticesAbove(composer);
    const changed = vi.fn();
    const unsubscribe = subscribeNoticeLift(changed);
    try {
      expect(noticeLift("bottom-right", 350)).toBe(212);
      measure.mockClear();
      record.setAttribute("aria-hidden", "true");
      await Promise.resolve();
      expect(noticeLift("bottom-right", 350)).toBeNull();
      expect(measure).not.toHaveBeenCalled();
      expect(changed).toHaveBeenCalled();
      changed.mockClear();
      record.removeAttribute("aria-hidden");
      await Promise.resolve();
      expect(changed).toHaveBeenCalled();
      expect(noticeLift("bottom-right", 350)).toBe(212);
    } finally {
      unsubscribe();
    }
  });

  it("not at all at the top of the window", () => {
    footFrom([0, 1200]);
    expect(noticeLift("top-right", 75)).toBeNull();
  });
});

describe("sharing the notice corners with controls", () => {
  it("uses the left corner only when the whole expanded stack fits below the words", () => {
    vi.stubGlobal("innerHeight", 900);
    const words = document.createElement("section");
    words.dataset.noticesBelowLeft = "";
    vi.spyOn(words, "getBoundingClientRect").mockReturnValue(
      new DOMRect(64, 340, 470, 220),
    );
    letGo = keepNoticesAbove(words);
    expect(leftCornerFree(300)).toBe(true);
    expect(leftCornerFree(310)).toBe(false);
    letGo?.();
    expect(leftCornerFree(300)).toBe(false);
  });

  it("reserves the list beside a sheet only with space for a full card", () => {
    const sheet = document.createElement("div");
    sheet.dataset.slot = "sheet-content";
    sheet.dataset.side = "right";
    Object.defineProperty(sheet, "clientWidth", { value: 576 });
    const foot = document.createElement("div");
    foot.dataset.slot = "sheet-footer";
    sheet.append(foot);
    letGo = keepNoticesAbove(foot);
    vi.stubGlobal("innerWidth", 1440);
    expect(leftCornerFree(100)).toBe(true);
    vi.stubGlobal("innerWidth", 900);
    expect(leftCornerFree(100)).toBe(false);
  });

  it("moves once past both controls when clearing the lower one would cover the next", () => {
    footFrom([870, 1100]);
    const higher = document.createElement("button");
    vi.spyOn(higher, "getBoundingClientRect").mockReturnValue(
      new DOMRect(1050, 500, 50, 30),
    );
    const release = keepNoticesAbove(higher);
    try {
      expect(noticeLift("bottom-right", 75)).toBe(108);
      expect(noticeLift("bottom-right", 250)).toBe(308);
    } finally {
      release?.();
    }
  });

  it("leaves room below a top switch only while it is mounted", () => {
    const control = document.createElement("button");
    vi.spyOn(control, "getBoundingClientRect").mockReturnValue(
      new DOMRect(20, 41, 142, 32),
    );
    letGo = keepNoticesBelow(control);
    expect(noticeTop()).toBe(89);
    expect(noticeLift("bottom-left", 75)).toBeNull();
    letGo?.();
    expect(noticeTop()).toBeNull();
  });
});
