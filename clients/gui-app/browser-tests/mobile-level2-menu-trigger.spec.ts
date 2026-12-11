import { expect, test, type Locator } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// A long name in a pane header's trigger truncates inside the trigger. The
// trigger is a Button, whose own `shrink-0` left it at its intrinsic width, so
// the row's other controls were pushed off screen. Whether a flex item shrinks
// is layout, which jsdom does not compute: this renders the production bar
// with a very long name in a narrow container.

const ROW = '[data-testid="mobile-tile-pane-header"]';
const TRIGGER = '[data-testid="mobile-tile-title-trigger"]';
const TITLE = '[data-testid="mobile-current-tile-title"]';
const MINIMAP = '[data-testid="content-minimap-button"]';

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function box(locator: Locator): Promise<Box> {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("element has no box");
  return found;
}

function right(b: Box): number {
  return b.x + b.width;
}

test.use({ viewport: { width: 1000, height: 400 } });

for (const width of [620, 444]) {
  test(`a long tile name truncates in the trigger and leaves the minimap button inside the row at ${String(width)} wide`, async ({
    page,
  }) => {
    await page.goto(
      `${fixture("mobile-level2-menu-trigger")}?width=${String(width)}`,
    );
    await expect(page.locator(MINIMAP)).toBeVisible();

    const row = await box(page.locator(ROW));
    const trigger = await box(page.locator(TRIGGER));
    const minimap = await box(page.locator(MINIMAP));
    expect(right(trigger)).toBeLessThanOrEqual(right(row));
    expect(minimap.x).toBeGreaterThanOrEqual(row.x);
    expect(right(minimap)).toBeLessThanOrEqual(right(row));
    expect(right(trigger)).toBeLessThanOrEqual(minimap.x);
    const truncated = await page
      .locator(TITLE)
      .evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(truncated).toBe(true);
  });
}
