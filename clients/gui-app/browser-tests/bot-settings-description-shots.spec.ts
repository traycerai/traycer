import { expect, test } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A bot's settings with a description, in dark: the dialog at 1280 x 800 and
// the phone's sheet at 390 x 844. The field holds the bot's description and is
// enabled. Pictures, saved with the test's output path: dialog-1280.png and
// sheet-390.png.

const BOT_ID = "bot-row-idle";
const DESCRIPTION =
  "Reviews pull requests for the payments service and reports what needs a fix before merge.";

for (const form of [
  { width: 1280, height: 800, name: "dialog-1280", label: "the dialog" },
  { width: 390, height: 844, name: "sheet-390", label: "the phone's sheet" },
]) {
  test.describe(`bot settings with a description in dark: ${form.label}`, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      colorScheme: "dark",
    });

    test("shows the bot's description in an enabled field", async ({
      page,
    }, testInfo) => {
      await page.goto(
        `${fixture("task-panel-bot-row")}?settings-dialog&theme=dark`,
      );
      await page.waitForFunction("window.__botRowProbe?.ready === true");
      expect(
        await page.evaluate(() =>
          document.documentElement.classList.contains("dark"),
        ),
        "the page is drawn dark",
      ).toBe(true);
      await page
        .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
        .getByTestId(`epic-sidebar-more-${BOT_ID}`)
        .click();
      await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await nextFrames(page, 6);

      const field = dialog.getByLabel("Description");
      await expect(field).toHaveValue(DESCRIPTION);
      await expect(field).toBeEnabled();

      const path = testInfo.outputPath(`${form.name}.png`);
      await page.screenshot({ path });
      await testInfo.attach(form.name, { path, contentType: "image/png" });
    });
  });
}
