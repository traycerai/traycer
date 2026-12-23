import { expect, test, type Locator } from "@playwright/test";
import { swipeHorizontally } from "./support/touch.ts";
import { fixture } from "./support/fixtures.ts";

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});

async function expectSelectedTabInRow(
  row: Locator,
  tab: Locator,
): Promise<void> {
  await expect(row).toBeVisible();
  await expect(tab).toHaveAttribute("aria-selected", "true");

  await expect
    .poll(async () => {
      const [rowBox, tabBox] = await Promise.all([
        row.boundingBox(),
        tab.boundingBox(),
      ]);
      if (rowBox === null || tabBox === null) return false;
      return (
        tabBox.x >= rowBox.x - 1 &&
        tabBox.x + tabBox.width <= rowBox.x + rowBox.width + 1
      );
    })
    .toBe(true);
}

test("opening the task panel drawer in portrait scrolls a selected More-appended tab into view", async ({
  page,
}, testInfo) => {
  const pageErrors: Array<string> = [];
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });

  await page.goto(`${fixture("mobile-swipe-split")}?shown=git-diff`);
  expect(pageErrors).toEqual([]);
  await expect(page.getByTestId("mobile-epic-tile-view")).toBeVisible();
  await swipeHorizontally(page, 382, 290, 400);

  await expectSelectedTabInRow(
    page.getByRole("tablist", { name: "Tab categories" }),
    page.getByTestId("mobile-switcher-tab-git-diff"),
  );

  await page.screenshot({
    path: testInfo.outputPath("selected-tab-in-view.png"),
  });
  expect(pageErrors).toEqual([]);
});

test.describe("landscape", () => {
  test.use({
    viewport: { width: 844, height: 390 },
    hasTouch: true,
    isMobile: true,
  });

  test("opening the task panel drawer from Switch tab in landscape scrolls a selected More-appended tab into view", async ({
    page,
  }, testInfo) => {
    const pageErrors: Array<string> = [];
    page.on("pageerror", (error) => {
      pageErrors.push(error.message);
    });

    await page.goto(`${fixture("mobile-swipe-split")}?shown=git-diff`);
    expect(pageErrors).toEqual([]);
    await expect(page.getByTestId("mobile-epic-second-tile")).toBeVisible();
    await page
      .getByTestId("mobile-epic-tile-view")
      .getByRole("button", { name: "Switch tab" })
      .first()
      .click();

    const drawer = page.getByTestId("mobile-task-panel-drawer");
    await expect(drawer).toBeVisible();
    const row = drawer.getByRole("tablist", { name: "Tab categories" });
    await expectSelectedTabInRow(
      row,
      drawer.getByTestId("mobile-switcher-tab-git-diff"),
    );
    // The drawer is wide here: the row must still be too long for it, or the
    // tab would be in view with no scroll.
    expect(await row.evaluate((element) => element.scrollLeft)).toBeGreaterThan(
      0,
    );

    await page.screenshot({
      path: testInfo.outputPath("selected-tab-in-view-landscape.png"),
    });
    expect(pageErrors).toEqual([]);
  });
});
