import { expect, test } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A thread whose start was deleted, in the dark theme (fixture
// `src/__tests__/browser/courier-thread-deleted-start.tsx`: the real list in
// the bubble view, in a thread of a bot whose own chat is held whole and no
// longer holds the message the thread branched from). The line at the top of
// the thread says so, on a wide screen and on a phone.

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

    test("the thread's first line says it started from a deleted message", async ({
      page,
    }, testInfo) => {
      await page.goto(fixture("courier-thread-deleted-start"));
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
        path: testInfo.outputPath(`thread-deleted-start-${String(width)}.png`),
      });
    });
  });
}
