import { expect, test } from "@playwright/test";
import { swipeHorizontally } from "./support/touch.ts";
import { fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __mobileHistoryPath?: () => string;
    __primaryDrawerOpen?: () => boolean;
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
}) => {
  await page.setViewportSize({ width: 900, height: 400 });
  await page.goto(fixture("mobile-swipe-split"));
  const primary = page.getByTestId("mobile-epic-tile-view");
  const secondary = page.getByTestId("mobile-epic-second-tile");
  await expect(primary).toBeVisible();
  await expect(secondary).toBeVisible();
  await primary.click({ position: { x: 80, y: 15 } });
  await swipeHorizontally(page, 892, 790, 15);
  // The swipe opens the task's drawer, for the task the engaged pane belongs to.
  await expect
    .poll(() => page.evaluate(() => window.__primaryDrawerOpen?.()))
    .toBe(true);
});
