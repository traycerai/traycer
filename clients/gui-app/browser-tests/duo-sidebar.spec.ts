import { expect, test, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";
import { swipeHorizontally } from "./support/touch.ts";

/**
 * The open iPhone Duo on its side: 952 x 669 with an 84pt status column. The
 * sidebar is hidden, and its button or an edge swipe docks it. Beside a second
 * tile, which leaves it no room, both slide it over. Held upright it shows one
 * tile, so there both always dock it.
 */
test.use({
  viewport: { width: 952, height: 669 },
  hasTouch: true,
  isMobile: true,
});

const drawer = (page: Page) => page.getByTestId("mobile-nav-drawer");
const strip = (page: Page) => page.getByTestId("side-tab-strip");
const showButton = (page: Page) => page.getByTestId("mobile-sidebar-button");
const taskRows = (page: Page) => strip(page).getByTestId("mobile-nav-task-row");
/** How long the finger rests after its move before it lifts, in seconds. */
const REST_S = 0.2;
/** In the content beside the sidebar, below the edge's middle. */
const BESIDE_EDGE = { x: 10, y: 440 };

/** Turns the screen: the clock's column at the right is a strip at the top upright. */
async function turn(page: Page, upright: boolean): Promise<void> {
  await page.evaluate(
    ({ right, top }) => {
      const { style } = document.documentElement;
      style.setProperty("--safe-area-inset-right", right);
      style.setProperty("--safe-area-inset-top", top);
    },
    upright ? { right: "0px", top: "82px" } : { right: "84px", top: "0px" },
  );
  await page.setViewportSize(
    upright ? { width: 669, height: 952 } : { width: 952, height: 669 },
  );
}

/** Gives the page an upright iPad's screen, which has no clock column. */
async function becomeUprightIpad(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.documentElement.style.setProperty(
      "--safe-area-inset-right",
      "0px",
    );
  });
  await page.setViewportSize({ width: 744, height: 1133 });
}

/** Shows a second tile, which leaves the docked sidebar no room, or takes it away. */
async function setSecondTile(page: Page, open: boolean): Promise<void> {
  await page.evaluate(
    (next) =>
      (
        window as Window & {
          __sideTabStripProbe?: { setSecondTile: (open: boolean) => void };
        }
      ).__sideTabStripProbe?.setSecondTile(next),
    open,
  );
}

async function contentWidth(page: Page): Promise<number> {
  return page
    .locator("main")
    .evaluate((node) => Math.round(node.getBoundingClientRect().width));
}

async function stripWidth(page: Page): Promise<number> {
  return strip(page).evaluate((node) =>
    Math.round(node.getBoundingClientRect().width),
  );
}

/**
 * Puts a finger `from` the sidebar's edge and drags it by `deltaX`, leaving it
 * down; the answer lifts it.
 * The lift is a rest after the move in the events' own timestamps, as
 * `swipeHorizontally` does: lifted sooner, Chrome is left gliding and the next
 * tap only stops the glide.
 */
async function holdSidebarEdge(
  page: Page,
  from: { readonly x: number; readonly y: number },
  deltaX: number,
): Promise<() => Promise<void>> {
  const edge = await strip(page).evaluate(
    (node) => node.getBoundingClientRect().right,
  );
  const cdp = await page.context().newCDPSession(page);
  const startedAt = Date.now() / 1000;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: edge + from.x, y: from.y }],
    timestamp: startedAt,
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x: edge + from.x + deltaX, y: from.y }],
    timestamp: startedAt + 0.05,
  });
  return async () => {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
      timestamp: startedAt + 0.05 + REST_S,
    });
    await cdp.detach();
  };
}

test.beforeEach(async ({ page }) => {
  await page.goto(`${fixture("side-tab-strip")}?edge=left&shell=duo&viewer=1`);
  await expect(showButton(page)).toBeVisible();
});

test("the button docks the sidebar, which stays through a task pick and swipes until its collapse button is tapped", async ({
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

  // The wide sidebar lists History's tasks, not the window's open tabs.
  await expect(taskRows(page).first()).toBeVisible();
  await expect(strip(page).locator("[data-task-list-row]")).toHaveCount(0);
  await taskRows(page).nth(2).tap();
  await swipeHorizontally(page, 200, 20, 400);
  await swipeHorizontally(page, 8, 200, 400);
  await expect(strip(page)).toBeInViewport();
  expect(await contentWidth(page)).toBe(628);

  await page.getByTestId("side-tab-strip-collapse").tap();
  await expect(showButton(page)).toBeVisible();
  expect(await contentWidth(page)).toBe(868);
});

test("a finger widens the docked sidebar, and the width is kept", async ({
  page,
}, testInfo) => {
  await showButton(page).tap();
  await expect.poll(() => stripWidth(page)).toBe(240);
  expect(await contentWidth(page)).toBe(628);

  const releaseWider = await holdSidebarEdge(page, BESIDE_EDGE, 100);
  await expect.poll(() => stripWidth(page)).toBe(340);
  expect(await contentWidth(page)).toBe(528);
  await releaseWider();

  // Far past the sidebar's maximum, which leaves the content more than 384:
  // held there, and after the release.
  const releaseFarPast = await holdSidebarEdge(page, BESIDE_EDGE, 400);
  await expect.poll(() => stripWidth(page)).toBe(400);
  expect(await contentWidth(page)).toBe(468);
  await releaseFarPast();
  await expect.poll(() => stripWidth(page)).toBe(400);
  await page.screenshot({ path: testInfo.outputPath("widest.png") });

  await page.getByTestId("side-tab-strip-collapse").tap();
  await expect(showButton(page)).toBeVisible();
  await showButton(page).tap();
  await expect.poll(() => stripWidth(page)).toBe(400);
});

test("a finger dragged well past the minimum puts the sidebar away, and it comes back at its width", async ({
  page,
}, testInfo) => {
  await showButton(page).tap();
  await expect.poll(() => stripWidth(page)).toBe(240);

  const releaseAtMinimum = await holdSidebarEdge(page, BESIDE_EDGE, -80);
  await expect.poll(() => stripWidth(page)).toBe(192);
  await expect(strip(page)).toHaveCSS("opacity", "1");
  await releaseAtMinimum();
  await expect.poll(() => stripWidth(page)).toBe(192);
  await expect(strip(page)).toBeInViewport();
  await expect(showButton(page)).toHaveCount(0);
  expect(await contentWidth(page)).toBe(676);

  const releaseFarPast = await holdSidebarEdge(page, BESIDE_EDGE, -200);
  await expect(strip(page)).toHaveCSS("opacity", "0.5");
  expect(await stripWidth(page)).toBe(192);
  await page.screenshot({ path: testInfo.outputPath("dimmed.png") });
  await releaseFarPast();
  await expect(showButton(page)).toBeVisible();
  await expect.poll(() => contentWidth(page)).toBe(868);

  await showButton(page).tap();
  await expect(strip(page)).toBeInViewport();
  await expect(strip(page)).toHaveCSS("opacity", "1");
  await expect.poll(() => stripWidth(page)).toBe(192);
  expect(await contentWidth(page)).toBe(676);
});

test("a finger that lands on the rows' side of the edge's middle still drags it", async ({
  page,
}, testInfo) => {
  await showButton(page).tap();
  await expect.poll(() => stripWidth(page)).toBe(240);
  const middle = await strip(page).evaluate((node) => {
    const { top, height } = node.getBoundingClientRect();
    return top + height / 2;
  });

  const release = await holdSidebarEdge(page, { x: -16, y: middle + 40 }, 80);
  await expect.poll(() => stripWidth(page)).toBe(320);
  await page.screenshot({ path: testInfo.outputPath("dragging.png") });
  await release();
  await expect.poll(() => stripWidth(page)).toBe(320);
});

test("a finger held on the edge has no text to select", async ({ page }) => {
  await showButton(page).tap();
  await expect.poll(() => stripWidth(page)).toBe(240);
  const selectable = await page
    .getByTestId("phone-strip-resize-handle")
    .evaluate((handle) =>
      [handle, ...handle.children].map(
        (node) => getComputedStyle(node).userSelect,
      ),
    );
  expect(selectable).toEqual(["none", "none"]);
});

test("a long unread name leaves the task list nothing to scroll sideways", async ({
  page,
}) => {
  await page.goto(
    `${fixture("side-tab-strip")}?edge=left&shell=duo&viewer=1&tasks=marks&names=1&unread=1`,
  );
  await showButton(page).tap();
  const name = strip(page).locator(
    '[data-testid="mobile-nav-task-name"][data-unread]',
  );
  await expect(name).toBeVisible();
  // Longer than the sidebar is wide.
  await name.evaluate((node) => {
    node.prepend("A task name that runs on past the sidebar's far edge, ");
  });
  const moved = await page
    .getByTestId("mobile-nav-task-scroller")
    .evaluate((scroller) => {
      scroller.scrollLeft = 200;
      return scroller.scrollLeft;
    });
  expect(moved).toBe(0);
});

test("a swipe docks the sidebar beside the content, as the button does", async ({
  page,
}, testInfo) => {
  await swipeHorizontally(page, 8, 200, 400);
  await expect(strip(page)).toBeInViewport();
  await expect(drawer(page)).toHaveCount(0);
  expect(await contentWidth(page)).toBe(628);
  await page.screenshot({ path: testInfo.outputPath("swiped.png") });

  await page.getByTestId("side-tab-strip-collapse").tap();
  await expect(showButton(page)).toBeVisible();
});

test("held upright, a swipe docks the sidebar beside the content too", async ({
  page,
}, testInfo) => {
  await turn(page, true);
  await expect(showButton(page)).toBeVisible();
  await swipeHorizontally(page, 8, 200, 400);
  await expect(strip(page)).toBeInViewport();
  await expect(drawer(page)).toHaveCount(0);
  expect(await contentWidth(page)).toBe(669 - 240);
  await page.screenshot({ path: testInfo.outputPath("swiped-upright.png") });
});

test("beside a second tile, a swipe carries the sidebar over the content and a task pick closes it", async ({
  page,
}, testInfo) => {
  await setSecondTile(page, true);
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

  // The task already on screen, whose pick changes no surface.
  await swipeHorizontally(page, 8, 200, 400);
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "open");
  await strip(page).locator("[data-open-task]").tap();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "closed");

  await swipeHorizontally(page, 8, 200, 400);
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "open");
  await taskRows(page).nth(2).tap();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "closed");
  await expect(showButton(page)).toBeVisible();
});

for (const ipad of [true, false]) {
  test(`slid over the content ${ipad ? "on an upright iPad" : "beside a second tile"}, the sidebar is as wide as the phone's menu, whatever its docked width`, async ({
    page,
  }, testInfo) => {
    await showButton(page).tap();
    await expect.poll(() => stripWidth(page)).toBe(240);
    await (
      await holdSidebarEdge(page, BESIDE_EDGE, -40)
    )();
    await expect.poll(() => stripWidth(page)).toBe(200);
    await page.getByTestId("side-tab-strip-collapse").tap();
    await expect(showButton(page)).toBeVisible();
    if (ipad) await becomeUprightIpad(page);
    else await setSecondTile(page, true);

    await swipeHorizontally(page, 8, 200, 400);
    await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "open");
    await page.screenshot({ path: testInfo.outputPath("over.png") });
    // `max-w-sm`, less the panel's own border.
    const menuWidth = await page.evaluate(
      () =>
        24 *
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    expect(await stripWidth(page)).toBe(menuWidth - 1);
    await expect(
      strip(page).getByTestId("phone-strip-resize-handle"),
    ).toHaveCount(0);
    if (ipad) {
      await expect(
        strip(page).getByTestId("side-strip-new-task"),
      ).toBeVisible();
      // The inset under the strip shows the panel's ground. The page's `md:`
      // styles clear the strip's own in the wider frame.
      const grounds = await drawer(page).evaluate((panel) =>
        [panel, panel.querySelector('[data-testid="side-tab-strip"]')].map(
          (node) => node && getComputedStyle(node).backgroundColor,
        ),
      );
      expect(grounds[0]).toBe(grounds[1]);
    }

    // Docked again, it has the person's width.
    await page.getByTestId("side-tab-strip-collapse").tap();
    await expect(drawer(page)).toHaveAttribute(
      "data-overlay-surface",
      "closed",
    );
    if (ipad) await turn(page, false);
    else await setSecondTile(page, false);
    await showButton(page).tap();
    await expect.poll(() => stripWidth(page)).toBe(200);
  });
}

test("a turn upright under the finger leaves the sidebar closed on the way back", async ({
  page,
}) => {
  await setSecondTile(page, true);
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
  await page.setViewportSize({ width: 402, height: 844 });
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

test("New Task is on the rail in both states, once", async ({ page }) => {
  const rail = page.locator("[data-mobile-rail-new-task]");
  const newTask = page.getByTestId("side-strip-new-task");
  for (const docked of [false, true]) {
    if (docked) await showButton(page).tap();
    await expect(newTask).toHaveCount(1);
    await expect(rail.getByTestId("side-strip-new-task")).toBeInViewport();
    const box = await newTask.boundingBox();
    if (box === null) throw new Error("New Task has no box");
    expect(box.width).toBe(44);
    expect(box.x).toBeGreaterThanOrEqual(868);
  }
  await turn(page, true);
  await expect(newTask).toHaveCount(1);
  await expect(rail.getByTestId("side-strip-new-task")).toBeInViewport();
});

test("a second tile hides the docked sidebar, and the button slides it over", async ({
  page,
}) => {
  await showButton(page).tap();
  expect(await contentWidth(page)).toBe(628);

  await setSecondTile(page, true);
  await expect(showButton(page)).toBeVisible();
  expect(await contentWidth(page)).toBe(868);
  await showButton(page).tap();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "open");
  expect(await contentWidth(page)).toBe(868);
  await page.touchscreen.tap(600, 400);
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "closed");

  await setSecondTile(page, false);
  await expect(strip(page)).toBeInViewport();
  expect(await contentWidth(page)).toBe(628);
});
