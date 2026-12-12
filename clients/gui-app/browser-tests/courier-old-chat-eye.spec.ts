import { expect, test, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// An old migrated bot chat, drawn as the real chat tile
// (`src/__tests__/browser/courier-old-chat-eye.tsx`). `?history=` is what the
// chat's host states about its old conversation. Each test takes a full
// screenshot of the page into its output.

declare global {
  interface Window {
    __eyeProbe?: {
      readonly ready: boolean;
      readonly hostRecordsSend: (text: string) => void;
      readonly chooseView: (detailed: boolean) => void;
    };
  }
}

test.use({
  colorScheme: "light",
  deviceScaleFactor: 1,
  viewport: { width: 1280, height: 800 },
});

async function openOldChat(
  page: Page,
  history: "unfolded" | "folded" | "none",
): Promise<void> {
  await page.goto(`${fixture("courier-old-chat-eye")}?history=${history}`);
  await expect(page.getByTestId("chat-tile")).toBeVisible();
  await expect(
    page.getByText(
      history === "folded" ? "Now add a tag to it" : "Summarise what we did",
    ),
  ).toBeVisible();
  await page.waitForFunction(() => window.__eyeProbe?.ready === true);
}

test("unfolded, the default view", async ({ page }, testInfo) => {
  await openOldChat(page, "unfolded");
  await page.screenshot({
    path: testInfo.outputPath("unfolded-default.png"),
    fullPage: true,
  });
});

test("unfolded, after the eye is clicked", async ({ page }, testInfo) => {
  await openOldChat(page, "unfolded");
  await page.getByTestId("courier-detailed-view-toggle").click();
  await page.screenshot({
    path: testInfo.outputPath("unfolded-after-eye.png"),
    fullPage: true,
  });
});

test("folded, the default view", async ({ page }, testInfo) => {
  await openOldChat(page, "folded");
  await page.screenshot({
    path: testInfo.outputPath("folded-default.png"),
    fullPage: true,
  });
});
