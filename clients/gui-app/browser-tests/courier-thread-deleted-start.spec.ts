import { expect, test } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A thread whose start was deleted, in the dark theme (fixture
// `src/__tests__/browser/courier-thread-deleted-start.tsx`: the real list in
// the bubble view, in a thread whose chat record carries `anchorRemovedAt`).
// The line at the top of the thread says so, on a wide screen and on a phone,
// with the bot's own chat open in the window and with a cold window that never
// opened it.

const SCROLLER = '[data-testid="chat-messages-scroll"]';
const LINE = "Started by you from a deleted message";

for (const { width, height, phone } of [
  { width: 1280, height: 800, phone: false },
  { width: 390, height: 640, phone: true },
] as const) {
  test.describe(`${String(width)} wide`, () => {
    test.use({
      viewport: { width, height },
      isMobile: phone,
      hasTouch: phone,
      deviceScaleFactor: 1,
    });

    for (const { name, query } of [
      { name: "a warm window", query: "" },
      {
        name: "a cold window, the bot's chat never opened",
        query: "?window=cold",
      },
    ] as const) {
      test(`the thread's first line says it started from a deleted message in ${name}`, async ({
        page,
      }, testInfo) => {
        await page.goto(`${fixture("courier-thread-deleted-start")}${query}`);
        const line = page.getByText(/^Started by/u);
        await expect(line).toHaveText(LINE);
        await expect(page.getByText(/since removed/u)).toHaveCount(0);
        await expect(
          page.locator(`${SCROLLER} [data-message-id]`).first(),
        ).toBeVisible();
        await expect(
          page.getByText("Which services does this rollout touch?"),
        ).toBeVisible();
        await expect(line).toBeInViewport();
        await nextFrames(page, 3);
        await page.screenshot({
          path: testInfo.outputPath(
            `thread-deleted-start-${query === "" ? "warm" : "cold"}-${String(width)}.png`,
          ),
        });
      });
    }
  });
}
