import { expect, test, type Page } from "@playwright/test";

import {
  boxOf,
  centreOf,
  fixture,
  nextFrames,
  wheelsDelivered,
} from "./support/fixtures.ts";

// SETTINGS > SECRETS, IN REAL CHROME: the bar over the selected secrets.
//
// The bar sticks to the foot of the page's scroller, out of the rows' way.
// Only real layout shows that it is on screen, that no row moved for it, and
// that it never covers the last row or the control holding the keyboard.

const ROW = '[data-testid="secret-environment-row"]';
const BAR = '[data-testid="secrets-selection-bar"]';

async function open(page: Page, count: number): Promise<void> {
  await page.goto(`${fixture("secrets-bulk-remove")}?count=${String(count)}`);
  await expect(page.locator(ROW)).toHaveCount(count);
  await expect(
    page.getByRole("checkbox", { name: "Select SERVICE_KEY_01" }),
  ).toBeEnabled();
  await nextFrames(page, 2);
}

/** Wheels the list until a further wheel no longer moves its last row. */
async function wheelToEnd(page: Page): Promise<void> {
  const last = page.locator(ROW).last();
  const { x, y } = await centreOf(page.locator(ROW).first());
  await page.mouse.move(x, y);
  let previous = Number.NaN;
  await expect
    .poll(async () => {
      await wheelsDelivered(page, [{ deltaX: 0, deltaY: 4000 }], 0);
      await nextFrames(page, 2);
      const top = (await boxOf(last)).y;
      const still = top === previous;
      previous = top;
      return still;
    })
    .toBe(true);
}

for (const viewport of [
  { width: 1100, height: 700 },
  { width: 390, height: 780 },
]) {
  const size = `${String(viewport.width)}x${String(viewport.height)}`;

  test(`the bar stays on screen and covers no row at ${size}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await open(page, 60);
    const first = page.locator(ROW).first();
    const second = page.locator(ROW).nth(1);
    const before = [await boxOf(first), await boxOf(second)];

    const box = await centreOf(
      page.getByRole("checkbox", { name: "Select SERVICE_KEY_01" }),
    );
    await page.mouse.click(box.x, box.y);
    const bar = page.locator(BAR);
    await expect(bar).toBeInViewport({ ratio: 1 });
    await nextFrames(page, 2);
    expect([await boxOf(first), await boxOf(second)]).toEqual(before);

    await wheelToEnd(page);

    const last = await boxOf(page.locator(ROW).last());
    expect(last.y + last.height).toBeLessThanOrEqual((await boxOf(bar)).y);
    await expect(page.locator(ROW).last()).toBeInViewport({ ratio: 1 });
    await expect(bar).toBeInViewport({ ratio: 1 });
  });
}

/** The control holding focus: its name, and whether the bar is over it. */
async function focused(
  page: Page,
): Promise<{ name: string; inBar: boolean; covered: boolean }> {
  return page.evaluate((selector) => {
    const active = document.activeElement;
    const bar = document.querySelector(selector);
    if (active === null || bar === null) {
      throw new Error("No focus, or no bar.");
    }
    const control = active.getBoundingClientRect();
    const over = bar.getBoundingClientRect();
    const inBar = bar.contains(active);
    return {
      name: active.getAttribute("aria-label") ?? active.textContent,
      inBar,
      covered:
        !inBar &&
        control.bottom > over.top &&
        control.top < over.bottom &&
        control.right > over.left &&
        control.left < over.right,
    };
  }, BAR);
}

test("tabbing past the fold never leaves focus under the bar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await open(page, 20);
  await page.getByRole("checkbox", { name: "Select SERVICE_KEY_01" }).focus();
  await page.keyboard.press("Space");
  await expect(page.locator(BAR)).toBeVisible();

  const names: string[] = [];
  const covered: string[] = [];
  // Three controls to a row; the bound only ends a walk that never arrives.
  for (let press = 0; press < 100; press += 1) {
    await page.keyboard.press("Tab");
    await nextFrames(page, 1);
    const at = await focused(page);
    if (at.inBar) break;
    names.push(at.name);
    if (at.covered) covered.push(at.name);
  }

  expect(names).toContain("Details for SERVICE_KEY_20");
  expect(covered).toEqual([]);
});
