import { expect, test } from "@playwright/test";
import { swipeHorizontally } from "./support/touch.ts";
import { centreOf, fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __mobileHistoryPath?: () => string;
    __threadPathPhoneProbe?: {
      readonly ready: true;
      readonly frontTileId: () => string | null;
      readonly frontInstanceId: () => string | null;
      readonly tileCount: (chatId: string) => number;
      readonly setActiveTileTab: (instanceId: string) => void;
    };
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

test("a second tap beside the menu while it slides shut leaves the page answering taps", async ({
  page,
}) => {
  await page.goto(fixture("mobile-swipe-navigation"));
  // The slowest slide the setting offers, so the second tap lands inside it on
  // a loaded runner too.
  await page.evaluate(
    'import("/src/stores/settings/theme-library-store.ts").then((m) => { m.useThemeLibraryStore.setState({ panelAnimationDuration: 500 }); })',
  );
  const drawer = page.getByTestId("mobile-nav-drawer");
  await expect(drawer).toBeAttached();
  await swipeHorizontally(page, 8, 100, 300);
  await expect(drawer).toHaveAttribute("data-overlay-surface", "open");
  // Where the panel's right edge was as each press landed.
  const presses = await drawer.evaluateHandle((panel) => {
    const rightEdges: number[] = [];
    window.addEventListener(
      "pointerdown",
      () => rightEdges.push(panel.getBoundingClientRect().right),
      { capture: true },
    );
    return rightEdges;
  });
  const openRightEdge = await drawer.evaluate(
    (panel) => panel.getBoundingClientRect().right,
  );

  await page.touchscreen.tap(370, 500);
  await page.waitForFunction((openEdge) => {
    const panel = document.querySelector('[data-testid="mobile-nav-drawer"]');
    return panel !== null && panel.getBoundingClientRect().right < openEdge;
  }, openRightEdge);
  await page.touchscreen.tap(370, 500);

  const [, secondPress] = await presses.jsonValue();
  expect(secondPress).toBeGreaterThan(0);
  expect(secondPress).toBeLessThan(openRightEdge);
  await expect(drawer).toHaveAttribute("data-overlay-surface", "closed");
  const historySwipes = page.getByLabel("Swipe for back and forward");
  const point = await centreOf(historySwipes);
  await page.touchscreen.tap(point.x, point.y);
  await expect(historySwipes).toBeChecked();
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

test("the Switch tab button opens the task drawer in landscape and releases its body lock", async ({
  page,
}) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto(`${fixture("thread-path-phone")}?split=1&picks=1`);
  await page.waitForFunction(
    () => window.__threadPathPhoneProbe?.ready === true,
  );

  const drawer = page.getByTestId("mobile-task-panel-drawer");
  await page
    .getByTestId("mobile-epic-second-tile")
    .getByRole("button", { name: "Switch tab" })
    .click();
  await expect(drawer).toBeVisible();
  await expect(page.getByTestId("mobile-tab-switcher-sheet")).toHaveCount(0);
  await page.keyboard.press("Escape");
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

test("the Switch tab button opens the task drawer at 720 by 540", async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 540 });
  await page.goto(`${fixture("thread-path-phone")}?picks=1`);
  await page.waitForFunction(
    () => window.__threadPathPhoneProbe?.ready === true,
  );
  await page
    .getByTestId("mobile-epic-tile-view")
    .getByRole("button", {
      name: "Switch tab",
    })
    .click();
  await expect(page.getByTestId("mobile-task-panel-drawer")).toBeVisible();
  await expect(page.getByTestId("mobile-tab-switcher-sheet")).toHaveCount(0);
});

test("a task drawer pick from the right pane replaces only that pane", async ({
  page,
}) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto(`${fixture("thread-path-phone")}?split=1&picks=1`);
  await page.waitForFunction(
    () => window.__threadPathPhoneProbe?.ready === true,
  );
  const drawer = page.getByTestId("mobile-task-panel-drawer");
  const left = page.getByTestId("mobile-epic-tile-view");
  const right = page.getByTestId("mobile-epic-second-tile");
  await expect(left).toContainText("Phone bot");
  await expect(right).toContainText("Nested thread T");
  await right.getByRole("button", { name: "Switch tab" }).click();
  await expect(drawer).toBeVisible();
  await drawer.getByRole("button", { name: "Docs bot", exact: true }).click();
  await expect(right).toContainText("Docs bot");
  await expect(left).toContainText("Phone bot");
  await expect(drawer).toBeHidden();
});
