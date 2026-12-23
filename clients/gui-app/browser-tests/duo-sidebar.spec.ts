import { expect, test, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";
import { swipeHorizontally } from "./support/touch.ts";

/**
 * The open iPhone Duo on its side: 952 x 669 with an 84pt status column. The
 * sidebar is hidden, its button docks it, and an edge swipe slides it over.
 */
test.use({
  viewport: { width: 952, height: 669 },
  hasTouch: true,
  isMobile: true,
});

const drawer = (page: Page) => page.getByTestId("mobile-nav-drawer");
const strip = (page: Page) => page.getByTestId("side-tab-strip");
const showButton = (page: Page) => page.getByTestId("mobile-sidebar-button");

async function contentWidth(page: Page): Promise<number> {
  return page
    .locator("main")
    .evaluate((node) => Math.round(node.getBoundingClientRect().width));
}

test.beforeEach(async ({ page }) => {
  await page.goto(`${fixture("side-tab-strip")}?edge=left&duo=1&viewer=1`);
  await expect(showButton(page)).toBeVisible();
});

test("the button docks the sidebar and only the button hides it", async ({
  page,
}, testInfo) => {
  expect(await contentWidth(page)).toBe(868);
  await page.screenshot({ path: testInfo.outputPath("hidden.png") });

  await showButton(page).tap();
  await expect(strip(page)).toBeInViewport();
  await expect(drawer(page)).toHaveCount(0);
  await expect(showButton(page)).toHaveCount(0);
  expect(await contentWidth(page)).toBe(628);
  await page.screenshot({ path: testInfo.outputPath("docked.png") });

  await strip(page).getByRole("tab").nth(2).tap();
  await swipeHorizontally(page, 200, 20, 400);
  await swipeHorizontally(page, 8, 200, 400);
  await expect(strip(page)).toBeInViewport();
  expect(await contentWidth(page)).toBe(628);

  await page.getByTestId("side-tab-strip-collapse").tap();
  await expect(showButton(page)).toBeVisible();
  expect(await contentWidth(page)).toBe(868);
});

test("a swipe carries the sidebar over the content and a task pick closes it", async ({
  page,
}, testInfo) => {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", x: number) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y: 400 }],
    });
  await touch("touchStart", 8);
  await touch("touchMove", 60);
  await touch("touchMove", 128);
  await expect
    .poll(() =>
      drawer(page).evaluate((node) =>
        Math.round(node.getBoundingClientRect().right),
      ),
    )
    .toBe(120);
  await touch("touchEnd", 128);
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "open");
  expect(await contentWidth(page)).toBe(868);
  await page.screenshot({ path: testInfo.outputPath("over.png") });

  // Move by move, each on its own frame: the panel's drag reads one per frame.
  await touch("touchStart", 200);
  for (const x of [170, 130, 80, 40]) {
    await touch("touchMove", x);
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(resolve)),
    );
  }
  await touch("touchEnd", 40);
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "closed");

  await swipeHorizontally(page, 8, 200, 400);
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "open");
  await strip(page).getByRole("tab").nth(2).tap();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "closed");
  await expect(showButton(page)).toBeVisible();

  // The task already on screen, whose pick changes no surface.
  await swipeHorizontally(page, 8, 200, 400);
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "open");
  await strip(page).getByRole("tab", { selected: true }).tap();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "closed");

  await swipeHorizontally(page, 8, 200, 400);
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "open");
  await strip(page).getByTestId("side-strip-all-tasks").tap();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "closed");
});

test("a turn upright under the finger leaves the sidebar closed on the way back", async ({
  page,
}) => {
  const cdp = await page.context().newCDPSession(page);
  const touchPoints = [{ x: 8, y: 400 }];
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints,
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x: 200, y: 400 }],
  });
  await expect(strip(page)).toBeInViewport();
  await page.setViewportSize({ width: 669, height: 952 });
  await expect(showButton(page)).toHaveCount(0);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await page.setViewportSize({ width: 952, height: 669 });
  await expect(showButton(page)).toBeVisible();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "closed");
  await expect(strip(page)).not.toBeInViewport();
});

test("New Task and Notifications are on the rail in both states, once each", async ({
  page,
}) => {
  const rail = page.locator("[data-mobile-status-rail]");
  const newTask = page.getByTestId("side-strip-new-task");
  const bell = page.getByTestId("notifications-bell");
  for (const docked of [false, true]) {
    if (docked) await showButton(page).tap();
    await expect(newTask).toHaveCount(1);
    await expect(rail.getByTestId("side-strip-new-task")).toBeInViewport();
    await expect(bell).toHaveCount(1);
    await expect(rail.getByTestId("notifications-bell")).toBeInViewport();
    const box = await newTask.boundingBox();
    if (box === null) throw new Error("New Task has no box");
    expect(box.width).toBe(44);
    expect(box.x).toBeGreaterThanOrEqual(868);
  }
  await page.setViewportSize({ width: 669, height: 952 });
  await expect(rail).toHaveCount(0);
  await expect(showButton(page)).toHaveCount(0);
  await expect(strip(page).getByTestId("side-strip-new-task")).toBeVisible();
});

test("the bell moves to the header while the keyboard takes the rail away", async ({
  page,
}) => {
  const rail = page.locator("[data-mobile-status-rail]");
  const bell = page.getByTestId("notifications-bell");
  const setKeyboardOpen = (open: boolean) =>
    page.evaluate(
      (next) =>
        (
          window as Window & {
            __sideTabStripProbe?: { setKeyboardOpen: (open: boolean) => void };
          }
        ).__sideTabStripProbe?.setKeyboardOpen(next),
      open,
    );
  await setKeyboardOpen(true);
  await expect(rail).toHaveCount(0);
  await expect(bell).toHaveCount(1);
  await expect(
    page.getByTestId("app-header").getByTestId("notifications-bell"),
  ).toBeInViewport();
  await setKeyboardOpen(false);
  await expect(rail.getByTestId("notifications-bell")).toBeInViewport();
});

test("a second tile hides the docked sidebar, and the button slides it over", async ({
  page,
}) => {
  const secondTile = (open: boolean) =>
    page.evaluate(
      (next) =>
        (
          window as Window & {
            __sideTabStripProbe?: { setSecondTile: (open: boolean) => void };
          }
        ).__sideTabStripProbe?.setSecondTile(next),
      open,
    );
  await showButton(page).tap();
  expect(await contentWidth(page)).toBe(628);

  await secondTile(true);
  await expect(showButton(page)).toBeVisible();
  expect(await contentWidth(page)).toBe(868);
  await showButton(page).tap();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "open");
  expect(await contentWidth(page)).toBe(868);
  await page.touchscreen.tap(600, 400);
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "closed");

  await secondTile(false);
  await expect(strip(page)).toBeInViewport();
  expect(await contentWidth(page)).toBe(628);
});

test("the button's dot says another task needs the person", async ({
  page,
}) => {
  const dot = page.getByTestId("mobile-sidebar-button-dot");
  await expect(dot).toHaveCount(0);
  await page.goto(
    `${fixture("side-tab-strip")}?edge=left&duo=1&viewer=1&scene=sections`,
  );
  await expect(dot).toBeVisible();
  await expect(showButton(page)).toHaveAccessibleName(
    "Show sidebar, another task needs you",
  );
});
