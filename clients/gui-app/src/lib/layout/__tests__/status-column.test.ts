import "../../../../__tests__/test-browser-apis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readStatusColumn } from "@/lib/layout/status-column";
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
