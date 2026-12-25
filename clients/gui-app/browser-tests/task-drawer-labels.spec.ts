import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { swipeHorizontally } from "./support/touch.ts";

// The phone's task panel in its real drawer. Closing a menu hands the focus
// back to its button, and whether that focus opens the button's label turns on
// the browser's own `:focus-visible`, so a real browser.

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});

/** The phone's Back button closes a menu with a scripted Escape (`useSystemBack`). */
async function pressBack(page: Page): Promise<void> {
  await page.evaluate(() => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
  });
}

const FILTERS = [
  { tab: "Bots", name: "Filter bots" },
  { tab: "Artifacts", name: "Filter artifacts" },
] as const;

for (const { tab, name } of FILTERS) {
  test(`the ${tab} filter's label stays down as a touch closes its menu, and opens for a key`, async ({
    page,
  }) => {
    await page.goto(fixture("mobile-swipe-split"));
    await expect(page.getByTestId("mobile-epic-tile-view")).toBeVisible();
    await swipeHorizontally(page, 382, 290, 400);
    const drawer = page.getByTestId("mobile-task-panel-drawer");
    await drawer.getByRole("tab", { name: tab }).tap();
    const filter = drawer.getByRole("button", { name });
    const menu = page.getByRole("menu");
    const label = page.getByRole("tooltip");

    const closings = [
      () => page.touchscreen.tap(150, 760),
      () => pressBack(page),
    ];
    for (const close of closings) {
      await filter.tap();
      await expect(menu).toBeVisible();
      await close();
      await expect(menu).toHaveCount(0);
      // The focus is back on the button, which is when a label would open.
      await expect(filter).toBeFocused();
      await nextFrames(page, 4);
      await expect(label).toHaveCount(0);
    }

    // A keyboard's own Escape leaves a focus that shows.
    await filter.tap();
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(label).toHaveText(name);
  });
}
