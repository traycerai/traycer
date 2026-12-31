import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  boxOf,
  centreOf,
  fixture,
  nextFrames,
  wheelsDelivered,
  type Box,
} from "./support/fixtures.ts";

// SETTINGS > SECRETS, IN REAL CHROME: the rows' boxes, and the bar over the
// selected secrets.
//
// A box shows under the pointer or the keyboard's focus and has its place at
// all times, and while the list is being selected from a press anywhere on a
// row's line ticks it: only real styles and hit testing show either. The bar
// sticks to the foot of the page's scroller, out of the rows' way. Only real
// layout shows that it is on screen, that no row moved for it, and that it
// never covers the last row or the control holding the keyboard.

const ROW = '[data-testid="secret-environment-row"]';
const BAR = '[data-testid="secrets-selection-bar"]';

async function open(page: Page, count: number): Promise<void> {
  await page.goto(`${fixture("secrets-bulk-remove")}?count=${String(count)}`);
  await expect(page.locator(ROW)).toHaveCount(count);
  await expect(boxAt(page, "SERVICE_KEY_01")).toBeEnabled();
  await nextFrames(page, 2);
}

function boxAt(page: Page, name: string): Locator {
  return page.getByRole("checkbox", { name: `Select ${name}` });
}

/** Where each of a row's parts is, from its box to its menu. */
async function partsOf(row: Locator): Promise<readonly Box[]> {
  return Promise.all([
    boxOf(row),
    boxOf(row.getByRole("checkbox")),
    boxOf(row.getByTestId("secret-row-name")),
    boxOf(row.getByTestId("secret-row-menu")),
  ]);
}

test("a box shows on hover, on focus and while selecting, and nothing moves", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await open(page, 3);
  const row = page.locator(ROW).nth(1);
  const box = boxAt(page, "SERVICE_KEY_02");
  const other = boxAt(page, "SERVICE_KEY_03");
  await page.mouse.move(1, 1);
  await expect(box).toHaveCSS("opacity", "0");
  const before = await partsOf(row);

  const { x, y } = await centreOf(row);
  await page.mouse.move(x, y);
  await expect(box).toHaveCSS("opacity", "1");
  await expect(other).toHaveCSS("opacity", "0");
  expect(await partsOf(row)).toEqual(before);

  await page.mouse.move(1, 1);
  await expect(box).toHaveCSS("opacity", "0");
  await boxAt(page, "SERVICE_KEY_01").focus();
  // The first row's opener and menu come before the second row's box.
  for (let press = 0; press < 3; press += 1) await page.keyboard.press("Tab");
  await expect(box).toBeFocused();
  await expect(box).toHaveCSS("opacity", "1");
  await expect(other).toHaveCSS("opacity", "0");

  await page.getByTestId("secrets-select").click();
  await page.mouse.move(1, 1);
  await expect(other).toHaveCSS("opacity", "1");
  expect(await partsOf(row)).toEqual(before);
});

test("a mouse press just beside a hovered box ticks it and opens no row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await open(page, 3);
  const box = boxAt(page, "SERVICE_KEY_02");
  const { x, y, width, height } = await boxOf(box);
  for (const [pressX, pressY] of [
    [x - 10, y + height / 2],
    [x + width + 10, y + height / 2],
    [x + width / 2, y - 12],
    [x + width / 2, y + height + 12],
  ] as const) {
    await page.mouse.click(pressX, pressY);
    await expect(box).toBeChecked();
    await expect(page.getByTestId("secret-row-usage")).toHaveCount(0);
    await page.getByTestId("secrets-select-cancel").click();
    await expect(box).not.toBeChecked();
  }
});

test("while selecting, a press anywhere on a row's line ticks it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await open(page, 3);
  await page.getByTestId("secrets-select").click();
  const row = page.locator(ROW).nth(1);
  const box = boxAt(page, "SERVICE_KEY_02");
  const line = await boxOf(row);
  const before = line.height;
  const y = line.y + line.height / 2;
  // Between the name and the date, on the name, and in front of the box.
  for (const [x, checked] of [
    [line.x + line.width / 2, true],
    [line.x + 90, false],
    [line.x + 4, true],
  ] as const) {
    await page.mouse.click(x, y);
    await expect(box).toBeChecked({ checked });
  }
  expect((await boxOf(row)).height).toBe(before);

  const menu = await centreOf(row.getByTestId("secret-row-menu"));
  await page.mouse.click(menu.x, menu.y);
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(box).toBeChecked();
});

test.describe("on touch", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("a tap where a box would be ticks nothing until Select", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await open(page, 3);
    const box = boxAt(page, "SERVICE_KEY_02");
    const { x, y } = await centreOf(box);
    await page.touchscreen.tap(x, y);
    await nextFrames(page, 2);
    await expect(box).toHaveCSS("opacity", "0");
    await expect(box).not.toBeChecked();

    await page.getByTestId("secrets-select").tap();
    await expect(box).toHaveCSS("opacity", "1");
    await page.touchscreen.tap(x, y);
    await expect(box).toBeChecked();
  });
});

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

    const box = await centreOf(boxAt(page, "SERVICE_KEY_01"));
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
  await boxAt(page, "SERVICE_KEY_01").focus();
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

  expect(names).toContain("Toggle selection for SERVICE_KEY_20");
  expect(covered).toEqual([]);
});
