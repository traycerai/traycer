import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The Detailed-view eye sits at the top right of a bot's chat. On a phone the
// task's panel drawer carries the same switch for the chat the header is for,
// so the eye is not drawn there: it sat over the person's own bubbles at the
// right edge. A tile the header is not for (a pane's, in the installed app on
// its side or on a tablet, whose own bar has no switch) still draws it, and so
// does desktop. The tile says which through `MobileHeaderChatContext`.

const SHOTS_DIR = process.env.MOBILE_S1_SHOTS_DIR;
const SIDE = process.env.MOBILE_S1_SIDE ?? "after";
const EYE = '[data-testid="courier-detailed-view-toggle"]';

async function openChat(page: Page, headerIsForChat: boolean): Promise<void> {
  await page.goto(
    `${fixture("courier-detailed-view-eye")}${headerIsForChat ? "?header=bot" : ""}`,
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

    test("a tile the header is not for (a pane) still draws its eye", async ({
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
    await openChat(page, false);

    const eye = await page.locator(EYE).boundingBox();
    const chat = await page.getByTestId("eye-chat").boundingBox();
    if (eye === null || chat === null) throw new Error("no boxes");
    expect(eye.y - chat.y).toBeCloseTo(12, 0);
    expect(chat.x + chat.width - (eye.x + eye.width)).toBeCloseTo(16, 0);
  });
});
