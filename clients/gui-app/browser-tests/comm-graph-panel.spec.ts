import { expect, test, type Locator, type Page } from "@playwright/test";
import { centreOf, fixture, wheelsDelivered } from "./support/fixtures.ts";

const LIST = "comm-graph-thread-panel-events";

/** Loads the panel and returns its list, once the newest rows are drawn. */
async function openPanel(page: Page): Promise<Locator> {
  await page.goto(fixture("comm-graph-panel"));
  const list = page.getByTestId(LIST);
  await expect(list.getByTestId(/^comm-graph-detail-row-/)).toHaveCount(100);
  return list;
}

/**
 * Wheels up to just short of where older rows are drawn, then crosses that line
 * and measures a visible row on both sides of the draw. Both readings are taken
 * in one page function, around the scroll event alone, so the reader's own
 * movement is not counted.
 */
async function readAcrossTheDraw(page: Page, list: Locator) {
  const { scrollTop, height } = await list.evaluate((element) => ({
    scrollTop: element.scrollTop,
    height: element.clientHeight,
  }));
  const pointer = await centreOf(list);
  await page.mouse.move(pointer.x, pointer.y);
  const shortOfTheLine = height * 1.5;
  await wheelsDelivered(
    page,
    [{ deltaX: 0, deltaY: shortOfTheLine - scrollTop }],
    0,
  );
  await expect
    .poll(() => list.evaluate((element) => element.scrollTop))
    .toBeLessThanOrEqual(shortOfTheLine + 1);
  await expect(list.getByTestId(/^comm-graph-detail-row-/)).toHaveCount(100);

  return list.evaluate(async (element) => {
    element.scrollTop = element.clientHeight / 2;
    const listTop = element.getBoundingClientRect().top;
    const row = Array.from(element.children).find(
      (child) => child.getBoundingClientRect().top >= listTop,
    );
    if (row === undefined) throw new Error("no row starts inside the list");
    const before = {
      top: row.getBoundingClientRect().top - listTop,
      rowsAbove: Array.from(element.children).indexOf(row),
    };
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    return {
      before,
      after: {
        top: row.getBoundingClientRect().top - listTop,
        rowsAbove: Array.from(element.children).indexOf(row),
      },
    };
  });
}

async function expectPlaceKept(page: Page, list: Locator): Promise<void> {
  const { before, after } = await readAcrossTheDraw(page, list);

  // The premise: older rows were added above the row between the readings.
  expect(after.rowsAbove).toBe(before.rowsAbove + 100);
  expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(1);
}

test.describe("communication graph message panel", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("opens at the newest row with 100 rows drawn", async ({ page }) => {
    const list = await openPanel(page);

    await expect(
      list.getByTestId("comm-graph-detail-row-host-a-250"),
    ).toBeInViewport();
    await expect(
      list.getByTestId("comm-graph-detail-row-host-a-151"),
    ).not.toBeInViewport();
  });

  test("keeps the reader's place when older rows are drawn", async ({
    page,
  }) => {
    const list = await openPanel(page);

    await expectPlaceKept(page, list);
  });

  test("keeps the reader's place in a browser that does not anchor scrolling", async ({
    page,
  }) => {
    const list = await openPanel(page);
    await list.evaluate((element) => {
      element.style.overflowAnchor = "none";
    });
    await expect(list).toHaveCSS("overflow-anchor", "none");

    await expectPlaceKept(page, list);
  });
});
