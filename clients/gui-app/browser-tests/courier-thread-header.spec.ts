import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The line over a thread: the thread's bot (a button that opens the bot's
// chat), the thread's title, and Follow and More. A bot named by its
// generated title can be long: its name truncates, capped at half the row,
// and Follow and More stay on the screen with the title keeping room. A wide
// tile with a normal name draws the bot at its natural width. Widths are the
// claim, so a real browser.

const SHOTS_DIR = process.env.MOBILE_S1_SHOTS_DIR;
const SIDE = process.env.MOBILE_S1_SIDE ?? "after";
const HEADER = '[data-testid="courier-thread-header"]';

async function openHeader(page: Page, name: "long" | "short"): Promise<void> {
  await page.goto(`${fixture("courier-thread-header")}?name=${name}`);
  await expect(page.locator(HEADER)).toBeVisible();
  await expect(page.getByTestId("courier-thread-more")).toBeVisible();
  await nextFrames(page, 3);
}

async function box(target: Locator) {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return found;
}

function botButton(page: Page): Locator {
  return page.locator(HEADER).getByRole("button", { name: /^Open / });
}

function titleOf(page: Page): Locator {
  return page.locator(HEADER).locator("b");
}

/** Whether the element's text is cut by an ellipsis. */
function isTruncated(target: Locator): Promise<boolean> {
  return target.evaluate((node) => node.scrollWidth > node.clientWidth);
}

for (const width of [360, 390] as const) {
  test.describe(`phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 640 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("a long bot name truncates and Follow and More stay on screen", async ({
      page,
    }) => {
      await openHeader(page, "long");
      if (SHOTS_DIR !== undefined) {
        await page.screenshot({
          path: `${SHOTS_DIR}/fix3-${SIDE}-${String(width)}.png`,
          clip: { x: 0, y: 0, width, height: 120 },
        });
      }

      const header = await box(page.locator(HEADER));
      const more = await box(page.getByTestId("courier-thread-more"));
      const follow = await box(page.getByTestId("courier-thread-follow"));
      const bot = await box(botButton(page));
      // Both buttons are fully inside the header and the viewport.
      expect(more.x + more.width).toBeLessThanOrEqual(
        Math.min(header.x + header.width, width) + 0.5,
      );
      expect(follow.x).toBeGreaterThanOrEqual(0);
      expect(follow.x + follow.width).toBeLessThanOrEqual(more.x + 0.5);
      // The bot's name is cut, to no more than half the row.
      expect(bot.width).toBeLessThanOrEqual(header.width / 2 + 1);
      expect(await isTruncated(botButton(page).locator("span.truncate"))).toBe(
        true,
      );
      // The thread's title keeps room.
      expect((await box(titleOf(page))).width).toBeGreaterThan(40);
    });
  });
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("a normal bot name is drawn whole, and Follow and More keep their places", async ({
    page,
  }) => {
    await openHeader(page, "short");

    const bot = await box(botButton(page));
    const follow = await box(page.getByTestId("courier-thread-follow"));
    const more = await box(page.getByTestId("courier-thread-more"));
    // Measured before the bot button could shrink: its natural width, and
    // Follow and More at the row's right end.
    expect(Math.abs(bot.width - 133.8)).toBeLessThanOrEqual(2);
    expect(Math.abs(follow.x - 1202)).toBeLessThanOrEqual(2);
    expect(Math.abs(more.x - 1236)).toBeLessThanOrEqual(2);
  });
});
