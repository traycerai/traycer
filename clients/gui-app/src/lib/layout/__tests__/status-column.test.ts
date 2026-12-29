import "../../../../__tests__/test-browser-apis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setCoveredAreas } from "@/lib/covered-areas";
import { readClockReach, readStatusColumn } from "@/lib/layout/status-column";
import { setMobileAppPlatform } from "@/lib/mobile-app";

type Insets = Partial<Record<"top" | "right" | "left", number>>;

function hold(width: number, height: number, insets: Insets): void {
  const root = document.documentElement;
  vi.spyOn(root, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(root, "clientHeight", "get").mockReturnValue(height);
  for (const edge of ["top", "right", "left"] as const) {
    root.style.setProperty(
      `--safe-area-inset-${edge}`,
      `${String(insets[edge] ?? 0)}px`,
    );
  }
  window.dispatchEvent(new Event("resize"));
}

afterEach(() => {
  vi.restoreAllMocks();
  document.documentElement.removeAttribute("style");
  window.dispatchEvent(new Event("resize"));
  setMobileAppPlatform(null);
  setCoveredAreas([]);
});

describe("readStatusColumn", () => {
  it.each([
    ["open", 951, 669, { right: 84 }],
    ["open", 475, 669, { right: 84 }],
    ["open-upright", 669, 951, { top: 82 }],
    ["closed-upright", 466, 678, { right: 84 }],
    ["closed-left", 678, 466, { left: 84 }],
    ["closed-right", 678, 466, { right: 84 }],
  ] as const)(
    "reads the iPhone Duo held %s at %d by %d",
    (held, width, height, insets) => {
      setMobileAppPlatform("ios");
      hold(width, height, insets);
      expect(readStatusColumn()).toBe(held);
    },
  );

  it.each([
    ["an upright phone", 402, 874, { top: 62 }],
    ["a phone on its side", 874, 402, { left: 62, right: 62 }],
    ["an iPad", 820, 1180, { top: 32 }],
    ["the Duo's closed size with the open one's strip", 466, 678, { top: 82 }],
    ["half of the open Duo's width", 334, 951, { top: 82 }],
  ] as const)("finds no place on %s", (_, width, height, insets) => {
    setMobileAppPlatform("ios");
    hold(width, height, insets);
    expect(readStatusColumn()).toBeNull();
  });

  it("finds none on Android at the Duo's size", () => {
    setMobileAppPlatform("android");
    hold(669, 951, { top: 82 });
    expect(readStatusColumn()).toBeNull();
  });
});

describe("readClockReach", () => {
  const rect = (x: number, y: number, width: number, height: number) => ({
    x,
    y,
    width,
    height,
  });
  // As iOS 27.3 reports them on the Duo's simulator, and longer.
  it.each([
    {
      held: "open",
      screen: [951, 669],
      insets: { right: 84 },
      area: rect(867, 0, 84, 124),
      reach: 124,
    },
    {
      held: "open, longer",
      screen: [951, 669],
      insets: { right: 84 },
      area: rect(867, 0, 84, 195),
      reach: 195,
    },
    {
      held: "open-upright",
      screen: [669, 951],
      insets: { top: 82 },
      area: rect(525, 0, 144, 82),
      reach: 144,
    },
    {
      held: "open-upright, longer",
      screen: [669, 951],
      insets: { top: 82 },
      area: rect(454, 0, 215, 82),
      reach: 215,
    },
    {
      held: "closed-upright",
      screen: [466, 678],
      insets: { right: 84 },
      area: rect(382, 0, 84, 245),
      reach: 245,
    },
    {
      held: "closed-left",
      screen: [678, 466],
      insets: { left: 84 },
      area: rect(0, 0, 84, 82),
      reach: 82,
    },
    {
      held: "closed-right",
      screen: [678, 466],
      insets: { right: 84 },
      area: rect(594, 384, 84, 82),
      reach: 82,
    },
    // Its camera's own area, and those of the turn before.
    {
      held: "closed-upright",
      screen: [466, 678],
      insets: { right: 84 },
      area: rect(400, 29, 37, 37),
      reach: null,
    },
    {
      held: "open",
      screen: [951, 669],
      insets: { right: 84 },
      area: rect(807, 0, 144, 82),
      reach: null,
    },
    {
      held: "open",
      screen: [951, 669],
      insets: { right: 84 },
      area: rect(827, 585, 124, 84),
      reach: null,
    },
    {
      held: "open-upright",
      screen: [669, 951],
      insets: { top: 82 },
      area: rect(585, 0, 84, 124),
      reach: null,
    },
  ] as const)(
    "reads $reach on the Duo held $held",
    ({ screen: [width, height], insets, area, reach }) => {
      setMobileAppPlatform("ios");
      hold(width, height, insets);
      setCoveredAreas([area]);
      expect(readClockReach()).toBe(reach);
    },
  );

  it("reads nothing where the system does not say", () => {
    setMobileAppPlatform("ios");
    hold(669, 951, { top: 82 });
    expect(readClockReach()).toBeNull();
  });
});
