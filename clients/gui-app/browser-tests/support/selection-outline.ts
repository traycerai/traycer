import { expect, type Locator, type Page } from "@playwright/test";

import type { Box } from "./fixtures.ts";

/** What a press would pick, outlined under the pointer. */
export function hoverOutline(within: Page | Locator): Locator {
  return within.locator("[data-canvas-selection-outline]:not(.ring-1)");
}

/** The largest edge by which two boxes differ. */
export function edgeApart(one: Box, other: Box): number {
  return Math.max(
    Math.abs(one.x - other.x),
    Math.abs(one.y - other.y),
    Math.abs(one.width - other.width),
    Math.abs(one.height - other.height),
  );
}

/**
 * Moves the pointer over what `measure` finds until that is outlined. One move
 * can be lost: made before the browser has drawn the page, or the app has
 * painted over a board, it does not get there. It is measured for every move,
 * as a page just loaded still moves what is in it to make room for the bar.
 */
export async function hoverUntilOutlined(
  page: Page,
  within: Page | Locator,
  measure: () => Promise<Box>,
): Promise<void> {
  let aside = 0;
  await expect
    .poll(async () => {
      const { x, y, width, height } = await measure();
      // A move to where the pointer already is may be none.
      aside = 1 - aside;
      await page.mouse.move(
        Math.round(x + width / 2) + aside,
        Math.round(y + height / 2),
      );
      const outlined = await hoverOutline(within).evaluateAll((drawn) =>
        drawn.map((outline) => {
          const at = outline.getBoundingClientRect();
          return { x: at.x, y: at.y, width: at.width, height: at.height };
        }),
      );
      return outlined.length === 1
        ? edgeApart(outlined[0], await measure())
        : Number.POSITIVE_INFINITY;
    })
    .toBeLessThanOrEqual(2);
}
