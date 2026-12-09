import { expect, test, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// An old chat's fold, in the real `ChatMessages` list under the bubble view's
// skin (fixture: `src/__tests__/browser/chat-old-history-fold.tsx`). A bot
// made before bots in tasks is drawn classic, whole, while nothing has been
// sent since. Once the person writes again its host records the cut, and the
// old conversation folds into one block: the fold eases in where the old rows
// were, the reader at the bottom stays at the bottom, and pressing the block
// opens and closes the old rows. Claims about geometry and input, so a real
// browser; the rows themselves are the product's own.

declare global {
  interface Window {
    __foldProbe?: {
      readonly ready: true;
      readonly setOldHistory: (state: "unfolded" | "folded") => void;
    };
  }
}

const SCROLLER = '[data-testid="chat-messages-scroll"]';

async function openFixture(page: Page): Promise<void> {
  await page.goto(fixture("chat-old-history-fold"));
  await page.waitForFunction(() => window.__foldProbe?.ready === true);
  await expect(page.locator(SCROLLER)).toBeVisible();
  await nextFrames(page, 3);
}

async function setOldHistory(
  page: Page,
  state: "unfolded" | "folded",
): Promise<void> {
  await page.evaluate((value) => {
    window.__foldProbe?.setOldHistory(value);
  }, state);
}

/** How far the list is from its true end, in CSS pixels. */
async function distanceFromEnd(page: Page): Promise<number> {
  return page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error("no scroller");
    return node.scrollHeight - node.scrollTop - node.clientHeight;
  }, SCROLLER);
}

function oldAnswer(page: Page) {
  return page.getByText(/^Old answer \d+, written before/u);
}

const fold = (page: Page) => page.getByTestId("old-history-fold");

test("an old chat with nothing sent since draws its old answers, with no fold", async ({
  page,
}) => {
  await openFixture(page);

  await expect(oldAnswer(page).first()).toBeVisible();
  await expect(fold(page)).toHaveCount(0);
  expect(await distanceFromEnd(page)).toBeLessThanOrEqual(2);
});

test("once its host records the cut, the old conversation folds into one block and the reader stays at the bottom", async ({
  page,
}) => {
  await openFixture(page);

  await setOldHistory(page, "folded");

  await expect(fold(page)).toHaveCount(1);
  await expect(fold(page)).toContainText("Earlier conversation");
  await expect(oldAnswer(page)).toHaveCount(0);
  await expect(page.getByText("The new bubble reply")).toBeVisible();
  await nextFrames(page, 4);
  expect(await distanceFromEnd(page)).toBeLessThanOrEqual(2);
});

test("the fold eases in rather than appearing at once", async ({ page }) => {
  await openFixture(page);

  await setOldHistory(page, "folded");

  await expect(fold(page)).toHaveCount(1);
  const transition = await fold(page).evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      properties: style.transitionProperty,
      duration: style.transitionDuration,
    };
  });
  expect(transition.properties).toContain("opacity");
  expect(transition.properties).toContain("grid-template-rows");
  expect(transition.duration).not.toBe("0s");
});

test("pressing the fold opens the old answers and pressing it again closes them", async ({
  page,
}) => {
  await openFixture(page);
  await setOldHistory(page, "folded");
  await expect(fold(page)).toHaveCount(1);
  await nextFrames(page, 3);

  const toggle = fold(page).getByRole("button");
  const point = await centreOf(toggle);
  await page.mouse.click(point.x, point.y);
  await expect(oldAnswer(page).first()).toBeVisible();
  await expect(fold(page)).toHaveCount(1);

  // The reader stays at the bottom through the opening, so the fold is far
  // above: bring the top of the list back before pressing it.
  await page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (node instanceof HTMLElement) node.scrollTop = 0;
  }, SCROLLER);
  await expect(fold(page)).toBeInViewport();
  await nextFrames(page, 3);
  const again = await centreOf(fold(page).getByRole("button"));
  await page.mouse.click(again.x, again.y);
  await expect(oldAnswer(page)).toHaveCount(0);
  await expect(fold(page)).toHaveCount(1);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 780 } });

  test("the fold fits the screen and the reader stays at the bottom", async ({
    page,
  }) => {
    await openFixture(page);

    await setOldHistory(page, "folded");

    await expect(fold(page)).toHaveCount(1);
    await nextFrames(page, 4);
    const box = await fold(page).boundingBox();
    if (box === null) throw new Error("the fold has no layout box");
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    expect(await distanceFromEnd(page)).toBeLessThanOrEqual(2);

    const point = await centreOf(fold(page).getByRole("button"));
    await page.mouse.click(point.x, point.y);
    await expect(oldAnswer(page).first()).toBeVisible();
  });
});
