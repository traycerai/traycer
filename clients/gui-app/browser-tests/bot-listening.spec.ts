import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// "Listening in Slack" beside the bot's settings and as the phone's sheet: it
// never scrolls sideways, and under long names a level and a count stay whole.
// A picture of each is saved with the test's output path.

const BOT_ID = "bot-row-idle";

async function openListening(page: Page, listening: string): Promise<Locator> {
  await page.goto(
    `${fixture("task-panel-bot-row")}?settings-dialog&theme=dark&settings-channels=one&settings-mentions=linear&settings-slack-app=connected&settings-listening=${listening}`,
  );
  await page.waitForFunction("window.__botRowProbe?.ready === true");
  await page
    .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
    .getByTestId(`epic-sidebar-more-${BOT_ID}`)
    .click();
  await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
  const settings = page.getByRole("dialog", { name: "Chat settings" });
  await settings.getByRole("tab", { name: "Channels" }).click();
  await settings.getByRole("button", { name: "Slack", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Listening in Slack" });
  await expect(panel).toBeVisible();
  return panel;
}

/** How far each match's text runs past its own box. */
function cutBy(matches: Locator): Promise<readonly number[]> {
  return matches.evaluateAll((nodes) =>
    nodes.map((node) => node.scrollWidth - node.clientWidth),
  );
}

for (const form of [
  { width: 1280, height: 800, label: "dialog" },
  { width: 390, height: 844, label: "sheet" },
]) {
  test.describe(`what a bot hears in the ${form.label}`, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      colorScheme: "dark",
    });

    for (const listening of ["set", "long", "none"]) {
      test(`fits with ${listening} places`, async ({ page }, testInfo) => {
        const panel = await openListening(page, listening);
        const none = listening === "none";
        await expect(
          panel.getByText(
            none ? "In no channels yet" : "5 channels, 12 threads",
          ),
        ).toBeVisible();
        await nextFrames(page, 6);
        await page.screenshot({
          path: testInfo.outputPath(`${form.label}-${listening}.png`),
        });

        const levels = panel.getByRole("combobox");
        await expect(levels).toHaveCount(none ? 0 : 2);
        const whole = [
          ...(await cutBy(panel)),
          ...(await cutBy(levels)),
          ...(await cutBy(panel.getByText(/posts in 24 h$/))),
          // A thread's channel is cut before its receiver.
          ...(await cutBy(panel.getByText("A Traycer thread"))),
        ];
        expect(Math.max(...whole)).toBeLessThanOrEqual(0);
      });
    }

    test("fits with every channel and thread", async ({ page }, testInfo) => {
      const panel = await openListening(page, "long");
      await panel
        .getByRole("button", { name: "5 channels, 12 threads" })
        .click();
      await expect(panel.getByRole("list", { name: "Threads" })).toBeVisible();
      await nextFrames(page, 6);
      await page.screenshot({
        path: testInfo.outputPath(`${form.label}-all.png`),
      });
      expect(Math.max(...(await cutBy(panel)))).toBeLessThanOrEqual(0);
    });
  });
}
