import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A bot's chat in the bubbles view when more than one person writes in it
// (fixture `src/__tests__/browser/courier-group-chat.tsx`: the real list over
// the viewer, a teammate and the bot; `?solo=1` is the same conversation with
// only the viewer writing). Where the bot's and the teammate's bubbles stand
// beside their face column, how many faces the chat draws, and whom the
// viewer's reply quote names: layout and paint, so a real browser.

const BOT_BUBBLE = "[data-courier-bubble]";
const MASCOT = '[data-testid^="bot-mascot-"]';
const AVATAR = '[data-testid="person-avatar"]';
const AUTHOR = "[data-courier-author]";
const STRIP = '[data-testid="courier-bubble-quote"]';
/** The column a person's message stands in, whoever wrote it. */
const PERSON_COLUMN = "[data-user-message-display]";
/** The bubble's frame inside that column. */
const PERSON_BUBBLE = `${PERSON_COLUMN} > [tabindex="-1"]`;
/** The face column, 24px, and the gap before the bubble, 8px. */
const FACE_COLUMN_AND_GAP_PX = 32;
const LAST_LINE = "Published. The notes";

const LAYOUTS = [
  { name: "desktop", width: 1000, height: 1200, touch: false },
  { name: "phone 390", width: 390, height: 1400, touch: true },
] as const;

async function openFixture(page: Page, solo: boolean): Promise<void> {
  await page.goto(`${fixture("courier-group-chat")}${solo ? "?solo=1" : ""}`);
  await expect(page.getByText(LAST_LINE)).toBeVisible();
  await expect(page.locator(STRIP)).toHaveCount(1);
  await nextFrames(page, 4);
}

async function lefts(page: Page, selector: string): Promise<number[]> {
  return page
    .locator(selector)
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().left),
    );
}

for (const layout of LAYOUTS) {
  test.describe(layout.name, () => {
    test.use({
      viewport: { width: layout.width, height: layout.height },
      isMobile: layout.touch,
      hasTouch: layout.touch,
      deviceScaleFactor: 1,
    });

    test("the bot's and the teammate's bubbles share one left edge, a face column in from the viewer's column", async ({
      page,
    }) => {
      await openFixture(page, false);

      const columnLeft = (
        await lefts(page, `[data-message-id="message-0"] ${PERSON_COLUMN}`)
      )[0];
      const botLefts = await lefts(page, BOT_BUBBLE);
      const teammateLefts = await lefts(
        page,
        `[data-courier-author="person"] ${PERSON_BUBBLE}`,
      );

      expect(botLefts.length).toBeGreaterThan(0);
      expect(teammateLefts).toHaveLength(3);
      for (const left of [...botLefts, ...teammateLefts]) {
        expect(
          Math.abs(left - (columnLeft + FACE_COLUMN_AND_GAP_PX)),
        ).toBeLessThanOrEqual(1);
      }
    });

    test("draws the mascot once per bot run, an avatar for each teammate run, and the quote names the teammate", async ({
      page,
    }) => {
      await openFixture(page, false);

      await expect(page.locator(MASCOT)).toHaveCount(4);
      await expect(page.locator(AVATAR)).toHaveCount(2);
      await expect(page.locator(STRIP)).toContainText("Dana Okafor");
    });

    test("fits the width", async ({ page }) => {
      await openFixture(page, false);

      const overflow = await page
        .locator('[data-testid="chat-messages-scroll"]')
        .evaluate((node) => node.scrollWidth - node.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });

    test("a chat only the viewer writes in draws no faces, and the quote says You", async ({
      page,
    }) => {
      await openFixture(page, true);

      await expect(page.locator(AUTHOR)).toHaveCount(0);
      await expect(page.locator(MASCOT)).toHaveCount(0);
      await expect(page.locator(AVATAR)).toHaveCount(0);
      await expect(page.locator(STRIP)).toContainText("You");
      await expect(page.locator(STRIP)).not.toContainText("Dana Okafor");
    });
  });
}
