import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A bot's chat with nothing in it, and a new thread's, in the bots view
// (fixture `src/__tests__/browser/courier-empty-start.tsx`: the real list in
// the courier skin over a transcript with no row, with a stand-in message box
// at the bottom of the tile). Each is drawn on a desktop and a phone.

type Chat = "bot" | "named" | "thread";

async function open(page: Page, chat: Chat, size: string): Promise<void> {
  await page.goto(`${fixture("courier-empty-start")}?chat=${chat}`);
  await nextFrames(page, 3);
  await page.screenshot({
    path: test.info().outputPath(`empty-start-${chat}-${size}.png`),
  });
}

function defineCases(size: "desktop" | "390"): void {
  test("an untitled bot opens with its mascot and its name, centred, over the message box", async ({
    page,
  }) => {
    await open(page, "bot", size);

    const start = page.getByTestId("courier-empty-start");
    await expect(start).toHaveText("New bot");
    await expect(start.locator('[data-testid^="bot-mascot-"]')).toBeVisible();
    for (const gone of [
      "new-bot-intro",
      "new-bot-waiting",
      "intro-choices",
      "chat-greeting-intro",
    ]) {
      await expect(page.getByTestId(gone)).toHaveCount(0);
    }

    const tile = await page.getByTestId("tile").boundingBox();
    const box = await page.getByTestId("message-box").boundingBox();
    const content = await start.boundingBox();
    if (tile === null || box === null || content === null) {
      throw new Error("no layout box");
    }
    expect(box.y + box.height).toBeGreaterThan(tile.y + tile.height - 40);
    expect(content.y + content.height).toBeLessThanOrEqual(box.y);
    const centre = content.x + content.width / 2;
    expect(Math.abs(centre - (tile.x + tile.width / 2))).toBeLessThan(2);
    await page.getByTestId("message-box").focus();
    await expect(page.getByTestId("message-box")).toBeFocused();
  });

  test("a titled bot names itself", async ({ page }) => {
    await open(page, "named", size);

    await expect(page.getByTestId("courier-empty-start")).toHaveText(
      "Release helper",
    );
  });

  test("a new thread keeps its title and its note in the same place", async ({
    page,
  }) => {
    await open(page, "thread", size);

    const start = page.getByTestId("courier-empty-start");
    await expect(start).toContainText("New thread with ");
    await expect(start).toContainText("The same bot, in a side conversation.");
    await expect(start.locator('[data-testid^="bot-mascot-"]')).toBeVisible();
  });
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1100, height: 760 } });
  defineCases("desktop");
});

test.describe("phone 390", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  defineCases("390");
});
