import { expect, test } from "@playwright/test";
import { swipeHorizontally } from "./support/touch.ts";
import { fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __mobileHistoryPath?: () => string;
  }
}

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});

test("panel default and history alternative respect the canvas", async ({
  page,
}, testInfo) => {
  await page.goto(fixture("mobile-swipe-navigation"));
  const drawer = page.getByTestId("mobile-nav-drawer");
  await expect(drawer).toBeAttached();
  await swipeHorizontally(page, 8, 100, 300);
  await expect(drawer).toHaveAttribute("data-overlay-surface", "open");
  const width = await drawer.evaluate(
    (node) => node.getBoundingClientRect().width,
  );
  expect(width).toBeLessThan(390);
  await page.screenshot({ path: testInfo.outputPath("task-panel.png") });
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveAttribute("data-overlay-surface", "closed");
  const canvas = page.getByTestId("canvas");
  const bounds = await canvas.boundingBox();
  if (bounds === null) throw new Error("canvas missing");
  await swipeHorizontally(page, 8, 100, bounds.y + bounds.height / 2);
  await expect(drawer).toHaveAttribute("data-overlay-surface", "closed");
  await page.getByLabel("Swipe for back and forward").check();
  await page.screenshot({
    path: testInfo.outputPath("history-preference.png"),
  });
  await swipeHorizontally(page, 8, 100, 300);
  await expect
    .poll(() => page.evaluate(() => window.__mobileHistoryPath?.()))
    .toBe("/first");
  await swipeHorizontally(page, 382, 290, 300);
  await expect
    .poll(() => page.evaluate(() => window.__mobileHistoryPath?.()))
    .toBe("/second");
  await expect(drawer).toHaveAttribute("data-overlay-surface", "closed");
});

test("the right-edge swipe opens the task drawer with the second split pane engaged", async ({
  page,
}) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto(fixture("mobile-swipe-split"));
  const primary = page.getByTestId("mobile-epic-tile-view");
  const secondary = page.getByTestId("mobile-epic-second-tile");
  await expect(primary).toBeVisible();
  await expect(secondary).toBeVisible();
  await secondary.click({ position: { x: 80, y: 150 } });
  await swipeHorizontally(page, 836, 734, 15);
  await expect(page.getByTestId("mobile-task-panel-drawer")).toBeVisible();
  await expect(page.getByTestId("mobile-tab-switcher-sheet")).toHaveCount(0);
});

test("the right-edge swipe opens the task drawer with one tile showing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 540 });
  await page.goto(fixture("mobile-swipe-split"));
  await expect(page.getByTestId("mobile-epic-tile-view")).toBeVisible();
  await expect(page.getByTestId("mobile-epic-second-tile")).toHaveCount(0);

  await swipeHorizontally(page, 712, 610, 15);

  await expect(page.getByTestId("mobile-task-panel-drawer")).toBeVisible();
  await expect(page.getByTestId("mobile-tab-switcher-sheet")).toHaveCount(0);
});

test("the drawer and the Switch tab sheet open in turn, the sheet within its width cap, and release their body locks", async ({
  page,
}) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto(fixture("mobile-swipe-split"));
  await expect(page.getByTestId("mobile-epic-second-tile")).toBeVisible();

  const drawer = page.getByTestId("mobile-task-panel-drawer");
  const sheet = page.getByTestId("mobile-tab-switcher-sheet");
  await swipeHorizontally(page, 836, 734, 15);
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();

  await page
    .getByTestId("mobile-epic-tile-view")
    .getByRole("button", { name: "Switch tab" })
    .click();
  await expect(sheet).toBeVisible();
  await expect(drawer).toBeHidden();
  const sheetBox = await sheet.boundingBox();
  if (sheetBox === null) throw new Error("sheet has no box");
  const maxWidth = await page.evaluate(
    () =>
      24 *
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
  );
  expect(sheetBox.width).toBeLessThanOrEqual(maxWidth);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(drawer).toBeHidden();
  await expect
    .poll(() =>
      page.locator("body").evaluate((body) => body.style.pointerEvents),
    )
    .not.toBe("none");
  await expect
    .poll(() => page.locator("body").getAttribute("data-scroll-locked"))
    .toBeNull();
});

test("Bots picked in the drawer leaves the wider sheet on one selected tab and one body, and the drawer shows it again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(fixture("mobile-swipe-split"));
  const drawer = page.getByTestId("mobile-task-panel-drawer");
  const drawerTab = page.getByRole("tab", { name: "Bots", exact: true });
  await expect(page.getByTestId("mobile-epic-tile-view")).toBeVisible();
  await swipeHorizontally(page, 382, 290, 400);
  await expect(drawer).toBeVisible();
  await drawerTab.scrollIntoViewIfNeeded();
  await drawerTab.click();
  await expect(drawerTab).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();

  await page.setViewportSize({ width: 900, height: 400 });
  await expect(page.getByTestId("mobile-epic-second-tile")).toBeVisible();
  await page
    .getByTestId("mobile-epic-tile-view")
    .getByRole("button", { name: "Switch tab" })
    .click();
  const sheet = page.getByTestId("mobile-tab-switcher-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("tab", { selected: true })).toHaveCount(1);
  await expect(sheet.getByRole("tabpanel")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();

  await page.setViewportSize({ width: 390, height: 844 });
  await swipeHorizontally(page, 382, 290, 400);
  await expect(drawer).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "Bots", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
});
