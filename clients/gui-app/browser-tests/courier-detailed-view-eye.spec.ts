import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The Detailed-view eye sits at the top right of a bot's chat. On a phone the
// header's More carries the same switch for the chat the header is for, so
// the eye is not drawn there: it sat over the person's own bubbles at the
// right edge. Past the phone breakpoint, and for a chat the header is not
// for, it is drawn where it always was.

const SHOTS_DIR = process.env.MOBILE_S1_SHOTS_DIR;
const SIDE = process.env.MOBILE_S1_SIDE ?? "after";
const EYE = '[data-testid="courier-detailed-view-toggle"]';

async function openChat(page: Page, engaged: boolean): Promise<void> {
  await page.goto(
    `${fixture("courier-detailed-view-eye")}?engaged=${engaged ? "1" : "0"}`,
  );
  await expect(page.getByTestId("eye-chat")).toBeVisible();
  await nextFrames(page, 4);
}

for (const width of [360, 390] as const) {
  test.describe(`phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 640 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("the chat the header is for draws no eye", async ({ page }) => {
      await openChat(page, true);
      if (SHOTS_DIR !== undefined) {
        await page.screenshot({
          path: `${SHOTS_DIR}/fix4-${SIDE}-${String(width)}.png`,
          clip: { x: 0, y: 0, width, height: 160 },
        });
      }

      await expect(page.locator(EYE)).toHaveCount(0);
    });

    test("a chat the header is not for still draws its eye", async ({
      page,
    }) => {
      await openChat(page, false);

      await expect(page.locator(EYE)).toBeVisible();
    });
  });
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("the eye is at the top right, as it was", async ({ page }) => {
    await openChat(page, true);

    const eye = await page.locator(EYE).boundingBox();
    const chat = await page.getByTestId("eye-chat").boundingBox();
    if (eye === null || chat === null) throw new Error("no boxes");
    expect(eye.y - chat.y).toBeCloseTo(12, 0);
    expect(chat.x + chat.width - (eye.x + eye.width)).toBeCloseTo(16, 0);
  });
});
