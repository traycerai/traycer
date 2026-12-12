import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The turn minimap in a bot's bubble view (fixture
// `src/__tests__/browser/courier-turn-minimap.tsx`: the real list under the
// bubble skin over thirty exchanges, and the phone tile bar's minimap button).
// On a desktop width the rail is on screen, hovering it opens the list of the
// person's messages, a pick brings that bubble into view flashed, and
// scrolling moves the current marker. On a phone width the rail is not drawn
// and the tile bar's button opens the same list. Layout, hit testing and
// scroll position, so a real browser.

const SCROLLER = '[data-testid="chat-messages-scroll"]';
const RAIL = '[data-testid="chat-turn-minimap"]';
const CONTROLS = '[role="group"][aria-label="Message minimap controls"]';
const CARD = '[data-testid="chat-turn-minimap-card"]';
const ROW = "[data-minimap-list-row]";
const EXCHANGES = 30;
/** An early person message, far above the reader at the end of the chat. */
const PICKED = 3;
const PICKED_ROW = `message-${String(PICKED * 2)}`;
const PICKED_TEXT = `Question ${String(PICKED)}:`;

async function openFixture(page: Page): Promise<void> {
  await page.goto(fixture("courier-turn-minimap"));
  await expect(page.locator(SCROLLER)).toBeVisible();
  await expect(page.getByText(`Question ${String(EXCHANGES - 1)}:`)).toBeVisible();
  await nextFrames(page, 4);
}

async function inView(page: Page, selector: string): Promise<boolean> {
  return page.evaluate(
    ([scroller, row]) => {
      const frame = document.querySelector(scroller)?.getBoundingClientRect();
      const box = document.querySelector(row)?.getBoundingClientRect();
      if (frame === undefined || box === undefined) return false;
      return box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1;
    },
    [SCROLLER, selector],
  );
}

async function expectLanded(page: Page): Promise<void> {
  const row = page.locator(`[data-message-id="${PICKED_ROW}"]`);
  await expect(row).toHaveAttribute("data-navigation-highlighted", "true");
  await expect.poll(() => inView(page, `[data-message-id="${PICKED_ROW}"]`)).toBe(true);
}

test.describe("desktop 1280", () => {
  test.use({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" });

  test("shows the rail, and hovering it lists each of the person's messages", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    await expect(page.locator("html")).toHaveClass(/(^|\s)dark(\s|$)/u);
    await expect(page.locator(RAIL)).toBeVisible();

    await page.locator(CONTROLS).hover();

    await expect(page.locator(CARD)).toBeVisible();
    await expect(page.locator(`${CARD} ${ROW}`)).toHaveCount(EXCHANGES);
    await expect(page.locator(`${CARD} ${ROW}`).first()).toContainText(
      "Question 0:",
    );
    await testInfo.attach("desktop-1280-dark-rail-open", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });

  test("picking an early entry brings that message into view, flashed", async ({
    page,
  }) => {
    await openFixture(page);
    await expect(page.locator(`[data-message-id="${PICKED_ROW}"]`)).toHaveCount(0);

    await page.locator(CONTROLS).hover();
    await page.locator(`${CARD} ${ROW}`).filter({ hasText: PICKED_TEXT }).click();

    await expectLanded(page);
  });

  test("scrolling the transcript moves the current marker", async ({ page }) => {
    await openFixture(page);
    const current = page.locator(
      '[data-testid="chat-turn-minimap-tick"][data-active="true"]',
    );
    await expect(current).toHaveCount(1);
    const before = await current.getAttribute("data-message-id");

    await page.locator(SCROLLER).evaluate((node) => {
      node.scrollTop = 0;
    });

    await expect
      .poll(() => current.getAttribute("data-message-id"))
      .not.toBe(before);
  });
});

test.describe("phone 390", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test("draws no rail, and the tile bar's button opens the list and lands a pick", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    await expect(page.locator(RAIL)).toHaveCount(0);

    await page.getByTestId("content-minimap-button").tap();

    const rows = page.getByTestId("content-minimap-drawer").locator(ROW);
    await expect(rows).toHaveCount(EXCHANGES);
    await testInfo.attach("phone-390-list-open", {
      body: await page.screenshot(),
      contentType: "image/png",
    });

    await rows.filter({ hasText: PICKED_TEXT }).tap();

    await expectLanded(page);
  });
});
