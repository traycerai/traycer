import { expect, test } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// Screenshots of replies to bot messages containing markdown (bold, link,
// inline code, bullet list) in light and dark themes: both the reply bubble's
// strip and the reply bar above the message box show clean plain text with no
// raw markdown symbols.

const SCROLLER = '[data-testid="chat-messages-scroll"]';
const STRIP = '[data-testid="courier-bubble-quote"]';
const BOT_NAME = "Release helper";

const CASES = [
  {
    name: "bold",
    label: "bold text",
    expectedStrip: "The database change (cloud, staging first):",
    expectedBar: "The database change (cloud, staging first):",
  },
  {
    name: "link",
    label: "a markdown link",
    expectedStrip: "Follow the runbook before starting the rollout.",
    expectedBar: "Follow the runbook before starting the rollout.",
  },
  {
    name: "code",
    label: "inline code",
    expectedStrip: "Run bun run setup in the workspace root before starting.",
    expectedBar: "Run bun run setup in the workspace root before starting.",
  },
  {
    name: "list",
    label: "a bullet list",
    expectedStrip: "first step",
    expectedBar: "first step · second step",
  },
] as const;

for (const scheme of ["light", "dark"] as const) {
  test.describe(`reply quote clean text in ${scheme}`, () => {
    test.use({
      viewport: { width: 1280, height: 800 },
      colorScheme: scheme,
    });

    for (const item of CASES) {
      test(`shows clean quote strip and reply bar for ${item.label}`, async ({
        page,
      }, testInfo) => {
        await page.goto(
          `${fixture("courier-quote-jump")}?markdown=${item.name}&theme=${scheme}`,
        );
        await page.waitForFunction("window.__quoteJumpProbe?.ready === true");
        expect(
          await page.evaluate(() =>
            document.documentElement.classList.contains("dark"),
          ),
          `the page is drawn ${scheme}`,
        ).toBe(scheme === "dark");
        await expect(page.locator(SCROLLER)).toBeVisible();
        await expect(page.locator(STRIP)).toHaveCount(2);
        await nextFrames(page, 6);

        const strip = page
          .locator(STRIP)
          .filter({ has: page.locator(`b:text-is("${BOT_NAME}")`) });
        const replyBar = page.getByTestId("courier-reply-bar");

        await expect(strip).toBeVisible();
        await expect(replyBar).toBeVisible();
        await expect(strip).toContainText(item.expectedStrip);
        await expect(replyBar).toContainText(item.expectedBar);

        for (const forbidden of ["*", "`", "]("]) {
          await expect(strip).not.toContainText(forbidden);
          await expect(replyBar).not.toContainText(forbidden);
        }

        const shotName = `${item.name}-${scheme}`;
        const path = testInfo.outputPath(`${shotName}.png`);
        await page.screenshot({ path });
        await testInfo.attach(shotName, { path, contentType: "image/png" });
      });
    }
  });
}
