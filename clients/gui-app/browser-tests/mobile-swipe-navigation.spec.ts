import { expect, test } from "@playwright/test";
import { swipeHorizontally } from "./support/touch.ts";
import { fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __mobileHistoryPath?: () => string;
    __primarySwitcherOpen?: () => boolean;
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

test("the selector swipe preserves the pane engaged before edge contact", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 900, height: 400 });
  await page.goto(fixture("mobile-swipe-split"));
  const primary = page.getByTestId("mobile-epic-tile-view");
  const secondary = page.getByTestId("mobile-epic-second-tile");
  await expect(primary).toBeVisible();
  await expect(secondary).toBeVisible();
  await primary.click({ position: { x: 80, y: 15 } });
  await swipeHorizontally(page, 892, 790, 15);
  await expect(page.getByTestId("mobile-tab-switcher-sheet")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.__primarySwitcherOpen?.()))
    .toBe(true);
  const panel = page.getByTestId("mobile-tab-switcher-sheet");
  const panelBox = await panel.boundingBox();
  if (panelBox === null) throw new Error("selector has no box");
  const maxWidth = await page.evaluate(
    () =>
      24 *
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
  );
  expect(panelBox.width).toBeLessThanOrEqual(maxWidth);
  await page.screenshot({ path: testInfo.outputPath("split-selector.png") });
});

test("a right-edge swipe in the bar form opens the tab switcher sheet, not the task panel drawer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(fixture("mobile-swipe-split"));
  await expect(page.getByTestId("mobile-epic-tile-view")).toBeVisible();
  await swipeHorizontally(page, 382, 290, 400);
  await expect(page.getByTestId("mobile-tab-switcher-sheet")).toBeVisible();
  await expect(page.getByTestId("mobile-task-panel-drawer")).toHaveCount(0);
});

test("a panel picked in the bar-form sheet (Bots) leaves the wider sheet on one selected tab and one body, and stays selected back at bar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(fixture("mobile-swipe-split"));
  const sheet = page.getByTestId("mobile-tab-switcher-sheet");
  const sheetTab = sheet.getByRole("tab", { name: "Bots", exact: true });
  await expect(page.getByTestId("mobile-epic-tile-view")).toBeVisible();
  await swipeHorizontally(page, 382, 290, 400);
  await expect(sheet).toBeVisible();
  await sheetTab.scrollIntoViewIfNeeded();
  await sheetTab.click();
  await expect(sheetTab).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();

  await page.setViewportSize({ width: 900, height: 400 });
  await expect(page.getByTestId("mobile-epic-second-tile")).toBeVisible();
  await page
    .getByTestId("mobile-epic-tile-view")
    .getByRole("button", { name: "Switch tab" })
    .click();
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("tab", { selected: true })).toHaveCount(1);
  await expect(sheet.getByRole("tabpanel")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();

  await page.setViewportSize({ width: 390, height: 844 });
  await swipeHorizontally(page, 382, 290, 400);
  await expect(sheet).toBeVisible();
  await expect(
    sheet.getByRole("tab", { name: "Bots", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
});

test("the bar-form tab switcher sheet lists Bots and leaves Threads out", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(fixture("mobile-swipe-split"));
  const sheet = page.getByTestId("mobile-tab-switcher-sheet");
  await expect(page.getByTestId("mobile-epic-tile-view")).toBeVisible();
  await swipeHorizontally(page, 382, 290, 400);
  await expect(sheet).toBeVisible();
  await expect(
    sheet.getByRole("tab", { name: "Bots", exact: true }),
  ).toBeVisible();
  await expect(
    sheet.getByRole("tab", { name: "Threads", exact: true }),
  ).toHaveCount(0);
});
