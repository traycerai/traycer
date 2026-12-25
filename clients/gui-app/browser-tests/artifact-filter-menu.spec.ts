import { expect, test } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// The phone drawer's Artifacts filter opens each of its lists inside the one
// menu. Whether the end of a list can be reached on a low screen is layout, so
// a real browser.

// A phone held sideways.
test.use({
  viewport: { width: 846, height: 372 },
  hasTouch: true,
  isMobile: true,
});

const LISTS = [
  { list: "Ordering", role: "menuitemradio", last: "Ascending" },
  { list: "Type", role: "menuitemcheckbox", last: "File" },
] as const;

for (const { list, role, last } of LISTS) {
  test(`with the window low, the last choice of ${list} scrolls fully into view`, async ({
    page,
  }) => {
    await page.goto(
      `${fixture("task-panel-tabs")}?drawer=1&view=artifacts&tree=1&font=15`,
    );
    await page.getByRole("button", { name: "Filter artifacts" }).tap();
    await page.getByRole("menuitem", { name: list }).tap();
    const choice = page.getByRole(role, { name: last });
    await expect(choice).toBeAttached();

    // The menu's own scroll range is all a finger has.
    await page
      .getByTestId("epic-sidebar-artifact-view-menu")
      .evaluate((menu) => {
        menu.scrollTop = menu.scrollHeight;
      });

    await expect(choice).toBeInViewport({ ratio: 1 });
  });
}
