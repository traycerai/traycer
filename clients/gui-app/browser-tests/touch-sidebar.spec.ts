import { expect, test, type Page } from "@playwright/test";
import { boxOf, fixture } from "./support/fixtures.ts";
import { notificationSeedRows } from "./support/notification-seed-rows.ts";
import { swipeHorizontally } from "./support/touch.ts";

/**
 * The sidebar on touch screens: open or hidden, never a strip of icons, with
 * its button and the bell together at the start of the top row in every state.
 */
test.use({ hasTouch: true, isMobile: true });

const IPAD_LANDSCAPE = { width: 1180, height: 820 };
const IPAD_PORTRAIT = { width: 820, height: 1180 };
const PHONE_LANDSCAPE = { width: 844, height: 402 };
const PHONE_PORTRAIT = { width: 402, height: 844 };
const DUO_LANDSCAPE = { width: 952, height: 669 };
const DUO_UPRIGHT = { width: 669, height: 951 };
const DUO_CLOSED = { width: 466, height: 678 };
const DUO_CLOSED_SIDE = { width: 678, height: 466 };

const drawer = (page: Page) => page.getByTestId("mobile-nav-drawer");
const strip = (page: Page) => page.getByTestId("side-tab-strip");
const showButton = (page: Page) => page.getByTestId("mobile-sidebar-button");
const hideButton = (page: Page) => page.getByTestId("side-tab-strip-collapse");
const bell = (page: Page) => page.getByTestId("notifications-bell");

async function open(
  page: Page,
  shell: "touch" | "duo" | "duo&column=left" | "duo&column=top",
  viewport: { readonly width: number; readonly height: number },
): Promise<void> {
  await page.setViewportSize(viewport);
  await page.goto(
    `${fixture("side-tab-strip")}?edge=left&shell=${shell}&viewer=1`,
  );
  await expect(page.getByTestId("app-header")).toBeVisible();
}

/** The left edges, top and width of the named buttons, each the one a finger would hit. */
async function places(
  page: Page,
  ids: ReadonlyArray<string>,
): Promise<ReadonlyArray<ReadonlyArray<number>>> {
  return page.evaluate(
    (testIds) =>
      testIds.map((id) => {
        const boxes = [
          ...document.querySelectorAll(`[data-testid="${id}"]`),
        ].flatMap((node) => {
          const box = node.getBoundingClientRect();
          const hit = document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          );
          return hit !== null && node.contains(hit) ? [box] : [];
        });
        if (boxes.length !== 1)
          throw new Error(`${id} can be pressed ${String(boxes.length)} times`);
        const [box] = boxes;
        return [box.left, box.top, box.width];
      }),
    ids,
  );
}

const HEADER_BUTTON = ["mobile-sidebar-button"] as const;
const SIDEBAR_BUTTON = ["side-tab-strip-collapse"] as const;
const DOCKED_PAIR = ["side-tab-strip-collapse", "notifications-bell"] as const;
const OVER_PAIR = [
  "side-tab-strip-collapse",
  "mobile-notifications-button",
] as const;
const MENU_PAIR = ["mobile-nav-close", "mobile-notifications-button"] as const;

/** Either of the bell's two forms. */
const anyBell = (page: Page) =>
  page.locator(
    '[data-testid="notifications-bell"], [data-testid="mobile-notifications-button"]',
  );
const headerBell = (page: Page) =>
  page.getByTestId("app-header").locator(anyBell(page));
const sheet = (page: Page) => page.getByTestId("notifications-mobile-sheet");

/** One size, side by side with no gap, from the start of the row. */
function expectTogether(boxes: ReadonlyArray<ReadonlyArray<number>>): void {
  const [[left, top, width]] = boxes;
  expect(width).toBeGreaterThan(36);
  expect(left).toBeLessThan(12);
  boxes.forEach((place, index) => {
    expect(place[0]).toBeCloseTo(left + index * width, 1);
    expect(place[1]).toBeCloseTo(top, 1);
    expect(place[2]).toBeCloseTo(width, 1);
  });
}

test("an iPad on its side starts with the sidebar open and keeps the choice to hide it through a turn", async ({
  page,
}, testInfo) => {
  await open(page, "touch", IPAD_LANDSCAPE);
  await expect(strip(page)).toBeInViewport();
  await expect(drawer(page)).toHaveCount(0);
  expectTogether(await places(page, DOCKED_PAIR));
  await expect(headerBell(page)).toHaveCount(0);
  const shownAt = await places(page, SIDEBAR_BUTTON);
  await page.screenshot({ path: testInfo.outputPath("ipad-open.png") });

  await hideButton(page).tap();
  await expect(showButton(page)).toBeVisible();
  await expect(strip(page)).not.toBeInViewport();
  expect(await places(page, HEADER_BUTTON)).toEqual(shownAt);
  await expect(headerBell(page)).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("ipad-hidden.png") });

  await page.setViewportSize(IPAD_PORTRAIT);
  await expect(showButton(page)).toBeVisible();
  await page.setViewportSize(IPAD_LANDSCAPE);
  await expect(showButton(page)).toBeVisible();
  await showButton(page).tap();
  await expect(strip(page)).toBeInViewport();
});

for (const { name, shell, viewport } of [
  { name: "ipad-upright", shell: "touch", viewport: IPAD_PORTRAIT },
  { name: "iphone-side", shell: "touch", viewport: PHONE_LANDSCAPE },
] as const) {
  test(`${name} starts with the sidebar hidden, its button stays put as it opens, and the bell is in it`, async ({
    page,
  }, testInfo) => {
    await open(page, shell, viewport);
    await expect(showButton(page)).toBeVisible();
    await expect(strip(page)).not.toBeInViewport();
    const shownAt = await places(page, HEADER_BUTTON);
    await expect(headerBell(page)).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`${name}-hidden.png`) });

    await showButton(page).tap();
    await expect(hideButton(page)).toBeInViewport();
    expect(await places(page, SIDEBAR_BUTTON)).toEqual(shownAt);
    expectTogether(await places(page, DOCKED_PAIR));
    await page.screenshot({ path: testInfo.outputPath(`${name}-open.png`) });

    await hideButton(page).tap();
    await expect(showButton(page)).toBeVisible();
    await expect(strip(page)).not.toBeInViewport();
  });
}

test("the open Duo keeps the bell on its rail, and the sidebar's button in place, as the sidebar opens", async ({
  page,
}, testInfo) => {
  await open(page, "duo", DUO_LANDSCAPE);
  const rail = page.locator("[data-mobile-status-rail]");
  const pair = async (toggle: string) => {
    const boxes = await places(page, [toggle, "notifications-bell"]);
    return { leading: boxes.slice(0, 1), bell: boxes[1] };
  };
  const hidden = await pair("mobile-sidebar-button");
  expectTogether(hidden.leading);
  const below = await rail.getByRole("button").first().boundingBox();
  expect(hidden.bell[0]).toBeGreaterThanOrEqual(868);
  expect(hidden.bell[1]).toBeGreaterThanOrEqual(108);
  expect(below?.y).toBeGreaterThanOrEqual(hidden.bell[1] + 44);
  expect(hidden.bell[2]).toBe(44);
  await page.screenshot({ path: testInfo.outputPath("duo-hidden.png") });

  await showButton(page).tap();
  await expect(hideButton(page)).toBeInViewport();
  expect(await pair("side-tab-strip-collapse")).toEqual(hidden);

  await page.evaluate(notificationSeedRows);
  await bell(page).tap();
  const center = page.getByTestId("notifications-popover");
  await expect(center).toBeInViewport({ ratio: 1 });
  const box = await center.boundingBox();
  if (box === null) throw new Error("the center has no box");
  // Beside the bell, toward the content, not under it down the rail.
  expect(box.x + box.width).toBeLessThanOrEqual(hidden.bell[0]);
  await page.screenshot({ path: testInfo.outputPath("duo-center.png") });
  await page.touchscreen.tap(700, 600);
  await expect(center).toBeHidden();

  // Upright, the clock is in a bar at the top: no rail, so the bell is back
  // beside the sidebar's button.
  await page.evaluate(() => {
    document.documentElement.style.setProperty(
      "--safe-area-inset-right",
      "0px",
    );
  });
  await page.setViewportSize({ width: 669, height: 952 });
  await expect(rail).toHaveCount(0);
  expectTogether(await places(page, DOCKED_PAIR));
});

test("the closed Duo has no menu button, keeps its bell on the rail, and a swipe from the edge opens the menu", async ({
  page,
}) => {
  await open(page, "duo", DUO_CLOSED);
  await expect(headerBell(page)).toHaveCount(0);
  await expect(page.getByTestId("mobile-nav-trigger")).toHaveCount(0);
  // Its clock and radios end at 167pt.
  const [bellAt] = await places(page, ["mobile-notifications-button"]);
  expect(bellAt[0]).toBeGreaterThanOrEqual(382);
  expect(bellAt[1]).toBeGreaterThanOrEqual(168);
  const rail = page.locator("[data-mobile-status-rail]");
  const below = await rail.getByRole("button").first().boundingBox();
  expect(below?.y).toBeGreaterThanOrEqual(bellAt[1] + 44);
  await swipeHorizontally(page, 8, 200, 400);
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "open");
  await expect(anyBell(page)).toHaveCount(1);
  await page.getByTestId("mobile-nav-close").tap();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "closed");
});

test("the closed Duo on its side keeps its buttons in the column at the left, and a swipe from the glass's edge opens the sidebar", async ({
  page,
}, testInfo) => {
  await open(page, "duo&column=left", DUO_CLOSED_SIDE);
  const buttons = page
    .locator("[data-mobile-rail-bell], [data-mobile-status-rail]")
    .getByRole("button");
  await expect(bell(page)).toBeVisible();
  const boxes = await Promise.all(
    (await buttons.all()).map(async (button) => {
      await expect(button).toBeInViewport({ ratio: 1 });
      const box = await button.boundingBox();
      if (box === null) throw new Error("a rail button has no box");
      return box;
    }),
  );
  boxes.sort((a, b) => a.y - b.y);
  expect(await bell(page).boundingBox()).toEqual(boxes[0]);
  let floor = 67;
  for (const box of boxes) {
    expect(box.x + box.width).toBeLessThanOrEqual(84);
    expect(box.y).toBeGreaterThanOrEqual(floor);
    floor = box.y + box.height;
  }
  await page.screenshot({ path: testInfo.outputPath("duo-closed-side.png") });

  await page.evaluate(notificationSeedRows);
  await bell(page).tap();
  const center = page.getByTestId("notifications-popover");
  await expect(center).toBeInViewport({ ratio: 1 });
  const box = await center.boundingBox();
  expect(box?.x).toBeGreaterThanOrEqual(64);
  await page.touchscreen.tap(670, 460);
  await expect(center).toBeHidden();

  await swipeHorizontally(page, 3, 200, 300);
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "open");
});

test("the closed Duo turned to its other side moves its buttons there, clear of the camera", async ({
  page,
}, testInfo) => {
  await open(page, "duo&column=left", DUO_CLOSED_SIDE);
  const buttons = page
    .locator("[data-mobile-rail-bell], [data-mobile-status-rail]")
    .getByRole("button");
  await expect(buttons.first()).toBeInViewport({ ratio: 1 });
  // The camera's edge at the top of the left column.
  expect((await buttons.first().boundingBox())?.y).toBeGreaterThanOrEqual(67);

  // The screen keeps its size, so no resize event comes with the new insets.
  await page.evaluate(() => {
    const root = document.documentElement.style;
    root.setProperty("--safe-area-inset-left", "0px");
    root.setProperty("--safe-area-inset-right", "84px");
  });
  await expect(
    page.locator('[data-mobile-status-rail="closed-right"]'),
  ).toHaveCount(1);
  for (const button of await buttons.all()) {
    await expect(button).toBeInViewport({ ratio: 1 });
    const box = await button.boundingBox();
    if (box === null) throw new Error("a rail button has no box");
    expect(box.x).toBeGreaterThanOrEqual(594);
    expect(box.y + box.height).toBeLessThanOrEqual(399);
  }
  await page.screenshot({ path: testInfo.outputPath("duo-closed-right.png") });
});

test("the open Duo held upright keeps its buttons in the strip across the top, clear of the clock", async ({
  page,
}, testInfo) => {
  await open(page, "duo&column=top", DUO_UPRIGHT);
  const newTask = page.getByTestId("side-strip-new-task");
  const usage = page
    .locator("[data-mobile-status-rail]")
    .getByRole("button", { name: "Usage limits" });
  await expect(headerBell(page)).toHaveCount(0);
  await expect(page.getByTestId("mobile-menu-unread-dot")).toHaveCount(0);

  const boxes = [];
  for (const button of [newTask, usage, bell(page)]) {
    await expect(button).toBeVisible();
    const box = await boxOf(button);
    // A tap in the strip's top 20pt scrolls to the top. The clock is at its
    // right end, from 545pt.
    expect(box.y).toBeGreaterThanOrEqual(20);
    expect(box.y + box.height).toBeLessThanOrEqual(82);
    expect(box.x + box.width).toBeLessThanOrEqual(545);
    boxes.push(box);
  }
  expect(boxes[0].x + boxes[0].width).toBeLessThan(boxes[1].x);
  expect(boxes[1].x + boxes[1].width).toBeLessThan(boxes[2].x);
  await page.screenshot({ path: testInfo.outputPath("duo-upright.png") });

  // The sidebar's button takes taps from the glass's edge and in the free
  // strip above it, a finger's size and more.
  const toggle = await boxOf(showButton(page));
  expect(boxes[0].x).toBeGreaterThan(toggle.x + toggle.width + 44);
  for (const [x, y] of [
    [2, toggle.y + 4],
    [toggle.x + toggle.width - 2, 60],
    [toggle.x + toggle.width / 2, toggle.y + toggle.height - 4],
  ]) {
    await page.touchscreen.tap(x, y);
    await expect(hideButton(page)).toBeInViewport();
    await hideButton(page).tap();
    await expect(showButton(page)).toBeVisible();
    await expect(strip(page)).not.toBeInViewport();
  }

  await bell(page).tap();
  const center = page.getByRole("heading", { name: "Notifications" });
  await expect(center).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("duo-upright-bell.png") });
  await page.keyboard.press("Escape");

  // Turned on its side, the same buttons are in the column.
  await page.setViewportSize(DUO_LANDSCAPE);
  await page.evaluate(() => {
    const { style } = document.documentElement;
    style.setProperty("--safe-area-inset-top", "0px");
    style.setProperty("--safe-area-inset-right", "84px");
  });
  await expect(page.locator('[data-mobile-rail-bell="open"]')).toBeVisible();
  expect((await boxOf(bell(page))).x).toBeGreaterThan(952 - 84);
});

for (const { name, shell, viewport, quiet, music } of [
  {
    name: "open and upright",
    shell: "duo&column=top",
    viewport: DUO_UPRIGHT,
    quiet: { x: 525, y: 0, width: 144, height: 82 },
    music: { x: 454, y: 0, width: 215, height: 82 },
  },
  {
    name: "open on its side",
    shell: "duo",
    viewport: DUO_LANDSCAPE,
    quiet: { x: 868, y: 0, width: 84, height: 124 },
    music: { x: 868, y: 0, width: 84, height: 195 },
  },
  {
    name: "closed and upright",
    shell: "duo",
    viewport: DUO_CLOSED,
    quiet: { x: 382, y: 0, width: 84, height: 174 },
    music: { x: 382, y: 0, width: 84, height: 245 },
  },
  {
    name: "closed on its side",
    shell: "duo&column=left",
    viewport: DUO_CLOSED_SIDE,
    quiet: { x: 0, y: 0, width: 84, height: 82 },
    music: { x: 0, y: 0, width: 84, height: 153 },
  },
] as const) {
  test(`the Duo ${name} moves its buttons clear of the clock while it is wider for music, and back`, async ({
    page,
  }, testInfo) => {
    await open(page, shell, viewport);
    const buttons = page
      .locator(
        "[data-mobile-rail-bell], [data-mobile-status-rail], [data-mobile-rail-new-task]",
      )
      .getByRole("button");
    const cover = (area: typeof quiet | typeof music) =>
      page.evaluate(
        `window.__sideTabStripProbe.setCoveredAreas([${JSON.stringify(area)}])`,
      );
    const boxes = async () =>
      Promise.all((await buttons.all()).map((button) => boxOf(button)));
    const overlaps = async (area: typeof quiet | typeof music) =>
      (await boxes()).filter(
        (box) =>
          box.x < area.x + area.width &&
          box.x + box.width > area.x &&
          box.y < area.y + area.height &&
          box.y + box.height > area.y,
      );
    await expect(buttons.first()).toBeVisible();

    await cover(quiet);
    await expect.poll(() => overlaps(quiet)).toEqual([]);
    const before = await boxes();
    expect(before.length).toBeGreaterThanOrEqual(3);

    await cover(music);
    await expect.poll(() => overlaps(music)).toEqual([]);
    for (const button of await buttons.all()) {
      await expect(button).toBeInViewport({ ratio: 1 });
    }
    await page.screenshot({ path: testInfo.outputPath("music.png") });

    await cover(quiet);
    await expect.poll(boxes).toEqual(before);
  });
}

test("the open Duo keeps its rail when the app is laid out at another shape while away", async ({
  page,
}) => {
  await open(page, "duo", DUO_LANDSCAPE);
  const rail = page.locator('[data-mobile-status-rail="open"]');
  await expect(rail).toHaveCount(1);
  // As iOS does for the app switcher: upright insets for one event, then the
  // screen's own again with no event and no frame between.
  const during = await page.evaluate(async () => {
    const root = document.documentElement.style;
    root.setProperty("--safe-area-inset-top", "82px");
    root.setProperty("--safe-area-inset-right", "0px");
    window.dispatchEvent(new Event("orientationchange"));
    await Promise.resolve();
    root.removeProperty("--safe-area-inset-top");
    root.setProperty("--safe-area-inset-right", "84px");
    return document.querySelectorAll("[data-mobile-status-rail]").length;
  });
  expect(during).toBe(0);
  await expect(rail).toHaveCount(1);
});

for (const { name, shell, viewport, keyboard, headerStays, newTask } of [
  {
    name: "open",
    shell: "duo",
    viewport: DUO_LANDSCAPE,
    keyboard: 264,
    headerStays: false,
    newTask: 0,
  },
  {
    name: "open, upright",
    shell: "duo&column=top",
    viewport: DUO_UPRIGHT,
    keyboard: 340,
    headerStays: true,
    newTask: 1,
  },
  {
    name: "closed",
    shell: "duo",
    viewport: DUO_CLOSED,
    keyboard: 300,
    headerStays: true,
    newTask: 0,
  },
] as const) {
  test(`the ${name} Duo keeps its rail in place while a message is typed`, async ({
    page,
  }, testInfo) => {
    await open(page, shell, viewport);
    const rail = page
      .locator("[data-mobile-rail-bell], [data-mobile-status-rail]")
      .getByRole("button");
    const boxes = async () =>
      Promise.all((await rail.all()).map((button) => button.boundingBox()));
    await expect(anyBell(page)).toBeVisible();
    const shownAt = await boxes();
    expect(shownAt.length).toBeGreaterThan(2);
    await page.evaluate((inset) => {
      const owner = document.createElement("div");
      owner.setAttribute("data-keyboard-focus-owner", "");
      const field = document.createElement("textarea");
      owner.append(field);
      document.body.append(owner);
      field.focus();
      document.documentElement.style.setProperty(
        "--keyboard-inset",
        `${String(inset)}px`,
      );
    }, keyboard);
    await page.evaluate(
      'import("/src/lib/native-keyboard.ts").then((m) => { m.setNativeKeyboardState({ open: true, transitioning: false }); })',
    );
    await expect(page.getByTestId("app-header")).toBeVisible({
      visible: headerStays,
    });
    expect(await boxes()).toEqual(shownAt);
    for (const box of shownAt) {
      if (box === null) throw new Error("a rail button has no box");
      expect(box.y + box.height).toBeLessThanOrEqual(
        viewport.height - keyboard,
      );
    }
    await expect(page.locator("[data-mobile-rail-new-task]")).toHaveCount(
      newTask,
    );
    await page.screenshot({ path: testInfo.outputPath("rail-typing.png") });
  });
}

for (const { name, viewport, inset, edge, ids, menus } of [
  {
    name: "an upright iPhone",
    viewport: PHONE_PORTRAIT,
    inset: 62,
    edge: "top",
    ids: ["mobile-nav-trigger", "mobile-nav-close"],
    menus: 1,
  },
  {
    name: "an upright iPad",
    viewport: IPAD_PORTRAIT,
    inset: 32,
    edge: "top",
    ids: ["mobile-sidebar-button", "side-tab-strip-collapse"],
    menus: 0,
  },
  {
    name: "an iPhone on its side",
    viewport: PHONE_LANDSCAPE,
    inset: 62,
    edge: "left",
    ids: ["mobile-sidebar-button", "side-tab-strip-collapse"],
    menus: 0,
  },
] as const) {
  test(`${name}'s sidebar button takes taps out to the corner, open and closed`, async ({
    page,
  }) => {
    await open(page, "touch", viewport);
    await page.evaluate(
      ([side, px]) => {
        document.documentElement.style.setProperty(
          `--safe-area-inset-${side}`,
          px,
        );
      },
      [edge, `${String(inset)}px`],
    );
    // Down to 20 from the top, above which the tap is the status bar's.
    const top = edge === "top" ? 21 : 2;
    const openMenu = page.locator('[data-overlay-surface="open"]');
    const [show, hide] = ids.map((id) => page.getByTestId(id));
    await expect(show).toBeInViewport({ ratio: 1 });
    const box = await boxOf(show);
    for (const [x, y] of [
      [2, top],
      [box.x + box.width - 2, top],
      [box.x + box.width / 2, box.y + box.height - 4],
    ]) {
      await page.touchscreen.tap(x, y);
      await expect(hide).toBeInViewport({ ratio: 1 });
      // The upright phone's menu says it is open or closed once it has landed.
      await expect(openMenu).toHaveCount(menus);
      expect(Math.abs((await boxOf(hide)).x - box.x)).toBeLessThan(1);
      await page.touchscreen.tap(x, y);
      await expect(hide).not.toBeInViewport();
      await expect(openMenu).toHaveCount(0);
    }
  });
}

test("a sidebar slid over the content goes away for its bell, which opens the sheet", async ({
  page,
}) => {
  // A phone on its side with two tiles open has no room to dock the sidebar.
  await open(page, "touch", PHONE_LANDSCAPE);
  await page.evaluate(() => {
    const probe = (
      window as Window & {
        __sideTabStripProbe?: { setSecondTile: (open: boolean) => void };
      }
    ).__sideTabStripProbe;
    if (probe === undefined) throw new Error("the fixture has no probe");
    probe.setSecondTile(true);
  });

  const shownAt = await places(page, HEADER_BUTTON);
  await showButton(page).tap();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "open");
  const over = await places(page, OVER_PAIR);
  expect(over.slice(0, 1)).toEqual(shownAt);
  expectTogether(over);
  await page.getByTestId("mobile-notifications-button").tap();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "closed");
  await expect(sheet(page)).toBeInViewport();
});

test("the upright phone's menu starts with the header's button in place, then the bell", async ({
  page,
}, testInfo) => {
  await open(page, "touch", PHONE_PORTRAIT);
  const shownAt = await places(page, ["mobile-nav-trigger"]);
  await expect(headerBell(page)).toHaveCount(0);
  const dot = page.getByTestId("mobile-menu-unread-dot");
  await expect(dot).toHaveCount(0);
  await page.evaluate(notificationSeedRows);
  await expect(dot).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("iphone-upright.png") });

  await page.getByTestId("mobile-nav-trigger").tap();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "open");
  await page.screenshot({ path: testInfo.outputPath("iphone-menu.png") });
  // The panel's travel is whole pixels, so it can rest a half pixel off.
  const over = await places(page, MENU_PAIR);
  expectTogether(over);
  expect(Math.abs(over[0][0] - shownAt[0][0])).toBeLessThan(1);
  expect(over[0].slice(1)).toEqual(shownAt[0].slice(1));
  await page.getByTestId("mobile-nav-close").tap();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "closed");
});
