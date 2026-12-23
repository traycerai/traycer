import { describe, expect, it } from "vitest";
import {
  tabStripScrollTarget,
  type TabSpan,
} from "@/lib/canvas/tab-strip-scroll-target";

const TABS: ReadonlyArray<TabSpan> = [
  { start: 0, end: 200 },
  { start: 200, end: 350 },
  { start: 350, end: 600 },
  { start: 600, end: 700 },
];

function target(active: number, viewport: number, current: number): number {
  return tabStripScrollTarget({
    tabs: TABS,
    active: TABS[active],
    viewport,
    current,
  });
}

describe("tabStripScrollTarget", () => {
  it("moves right to the first tab start that shows the active tab whole", () => {
    // 700 - 400 = 300 would cut the second tab; the next start is 350.
    expect(target(3, 400, 0)).toBe(350);
  });

  it("moves left to the active tab's own start", () => {
    expect(target(1, 300, 600)).toBe(200);
  });

  it("stays when the active tab is whole and the strip rests on a tab", () => {
    expect(target(2, 400, 200)).toBe(200);
  });

  it("goes to the nearest tab start when it was scrolled mid-tab", () => {
    expect(target(2, 400, 230)).toBe(200);
    expect(target(2, 400, 330)).toBe(350);
  });

  it("shows the start of a tab wider than the strip", () => {
    expect(target(2, 120, 0)).toBe(350);
  });
});
