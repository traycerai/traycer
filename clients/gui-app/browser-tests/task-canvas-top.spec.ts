import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The task's canvas starts at the top of its column: nothing stands above its
// frame, at a desktop, a tablet and a phone width. Where the frame sits is the
// claim, so a real browser, over the real `EpicShell`.

async function open(page: Page): Promise<void> {
  await page.goto(fixture("task-canvas-top"));
  await expect(page.locator("[data-epic-canvas-frame]")).toBeVisible();
  await nextFrames(page, 2);
}

for (const [name, width] of [
  ["desktop", 1280],
  ["tablet", 768],
  ["phone", 390],
] as const) {
  test(`${name} ${width}: no status row stands above the canvas, whose frame starts at the top of its column`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await open(page);

    await expect(page.getByTestId("epic-shell-status-row")).toHaveCount(0);
    const geometry = await page.evaluate(() => {
      const column = document.querySelector('[data-testid="column"]');
      const frame = document.querySelector("[data-epic-canvas-frame]");
      if (column === null || frame === null) throw new Error("no layout");
      const above = Array.from(frame.parentElement?.children ?? []).indexOf(
        frame,
      );
      return {
        columnTop: column.getBoundingClientRect().top,
        frameTop: frame.getBoundingClientRect().top,
        siblingsAbove: above,
        canvasTop: (frame.firstElementChild ?? frame).getBoundingClientRect()
          .top,
      };
    });
    expect(geometry.siblingsAbove).toBe(0);
    expect(geometry.frameTop).toBe(geometry.columnTop);
    expect(geometry.canvasTop).toBeGreaterThanOrEqual(geometry.frameTop);
    expect(geometry.canvasTop - geometry.frameTop).toBeLessThanOrEqual(1);
  });
}
