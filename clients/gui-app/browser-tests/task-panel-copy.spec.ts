import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The Artifacts tab is the desktop's tree and carries no footer line in either
// layout. `?view=` opens the panel on a tab.

const ARTIFACTS_FOOTER = /What the bots made in this task/u;

async function openView(
  page: Page,
  view: string,
  drawer: boolean,
): Promise<void> {
  await page.goto(
    `${fixture("task-panel-tabs")}?drawer=${drawer ? "1" : "0"}&view=${view}`,
  );
  await expect(page.getByTestId("mobile-switcher-tab-bots")).toBeVisible();
  await nextFrames(page, 4);
}

for (const width of [360, 390] as const) {
  test.describe(`touch phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 740 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("the Artifacts tab has no footer line", async ({ page }) => {
      await openView(page, "artifacts", true);

      await expect(
        page.getByTestId("epic-left-panel-section-artifacts"),
      ).toBeVisible();
      await expect(page.getByText(ARTIFACTS_FOOTER)).toHaveCount(0);
    });
  });
}
