import { expect, test, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";
import { notificationSeedRows } from "./support/notification-seed-rows.ts";
import { swipeHorizontally } from "./support/touch.ts";

/**
 * The sidebar on touch screens: open or hidden, never a strip of icons, with
 * its button, the bell and History together at the start of the top row in
 * every state.
 */
test.use({ hasTouch: true, isMobile: true });

const IPAD_LANDSCAPE = { width: 1180, height: 820 };
const IPAD_PORTRAIT = { width: 820, height: 1180 };
const PHONE_LANDSCAPE = { width: 844, height: 402 };
const PHONE_PORTRAIT = { width: 402, height: 844 };
const DUO_LANDSCAPE = { width: 952, height: 669 };
const DUO_CLOSED = { width: 466, height: 669 };

const drawer = (page: Page) => page.getByTestId("mobile-nav-drawer");
const strip = (page: Page) => page.getByTestId("side-tab-strip");
const showButton = (page: Page) => page.getByTestId("mobile-sidebar-button");
const hideButton = (page: Page) => page.getByTestId("side-tab-strip-collapse");
const bell = (page: Page) => page.getByTestId("notifications-bell");

async function open(
  page: Page,
  shell: "touch" | "duo",
  viewport: { readonly width: number; readonly height: number },
): Promise<void> {
  await page.setViewportSize(viewport);
  await page.goto(
    `${fixture("side-tab-strip")}?edge=left&shell=${shell}&viewer=1`,
  );
  await expect(page.getByTestId("app-header")).toBeVisible();
}

/** The left edges, top and width of the row's three buttons, each the one a finger would hit. */
async function trio(
  page: Page,
  ids: readonly [string, string, string],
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

const HEADER_TRIO = [
  "mobile-sidebar-button",
  "notifications-bell",
  "history-button",
] as const;
const SIDEBAR_TRIO = [
  "side-tab-strip-collapse",
  "notifications-bell",
  "history-button",
] as const;
const MENU_TRIO = [
  "mobile-nav-trigger",
  "mobile-notifications-button",
  "history-button",
] as const;
const MENU_OPEN_TRIO = [
  "mobile-nav-close",
  "mobile-notifications-button",
  "history-button",
] as const;

/** One size, side by side with no gap, from the start of the row. */
function expectTogether(places: ReadonlyArray<ReadonlyArray<number>>): void {
  const [[left, top, width]] = places;
  expect(width).toBeGreaterThan(36);
  expect(left).toBeLessThan(12);
  places.forEach((place, index) => {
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
  const places = await trio(page, SIDEBAR_TRIO);
  expectTogether(places);
  await page.screenshot({ path: testInfo.outputPath("ipad-open.png") });

  await hideButton(page).tap();
  await expect(showButton(page)).toBeVisible();
  await expect(strip(page)).not.toBeInViewport();
  expect(await trio(page, HEADER_TRIO)).toEqual(places);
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
  test(`${name} starts with the sidebar hidden and the three buttons stay put as it opens`, async ({
    page,
  }, testInfo) => {
    await open(page, shell, viewport);
    await expect(showButton(page)).toBeVisible();
    await expect(strip(page)).not.toBeInViewport();
    const places = await trio(page, HEADER_TRIO);
    expectTogether(places);
    await page.screenshot({ path: testInfo.outputPath(`${name}-hidden.png`) });

    await showButton(page).tap();
    await expect(hideButton(page)).toBeInViewport();
    expect(await trio(page, SIDEBAR_TRIO)).toEqual(places);
    await page.screenshot({ path: testInfo.outputPath(`${name}-open.png`) });

    await hideButton(page).tap();
    await expect(showButton(page)).toBeVisible();
    await expect(strip(page)).not.toBeInViewport();
  });
}

test("the open Duo keeps the bell on its rail, and the other two together, as the sidebar opens", async ({
  page,
}, testInfo) => {
  await open(page, "duo", DUO_LANDSCAPE);
  const rail = page.locator("[data-mobile-status-rail]");
  const pair = async (toggle: string) => {
    const places = await trio(page, [
      toggle,
      "history-button",
      "notifications-bell",
    ]);
    return { leading: places.slice(0, 2), bell: places[2] };
  };
  const hidden = await pair("mobile-sidebar-button");
  expectTogether(hidden.leading);
  await expect(rail.getByRole("button").first()).toHaveAttribute(
    "data-testid",
    "notifications-bell",
  );
  expect(hidden.bell[0]).toBeGreaterThanOrEqual(868);
  expect(hidden.bell[1]).toBeGreaterThanOrEqual(108);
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
  // between the sidebar's button and History.
  await page.evaluate(() => {
    document.documentElement.style.setProperty(
      "--safe-area-inset-right",
      "0px",
    );
  });
  await page.setViewportSize({ width: 669, height: 952 });
  await expect(rail).toHaveCount(0);
  expectTogether(await trio(page, SIDEBAR_TRIO));
});

test("the closed Duo has no menu button, and a swipe from the edge opens the menu", async ({
  page,
}) => {
  await open(page, "duo", DUO_CLOSED);
  const header = page.getByTestId("app-header");
  await expect(header.getByTestId("history-button")).toBeVisible();
  await expect(page.getByTestId("mobile-nav-trigger")).toHaveCount(0);
  await swipeHorizontally(page, 8, 200, 400);
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "open");
});

test("the hidden sidebar's bell opens the center under itself", async ({
  page,
}, testInfo) => {
  await open(page, "touch", IPAD_PORTRAIT);
  await page.evaluate(notificationSeedRows);
  await expect(page.getByTestId("notifications-quiet-dot")).toBeInViewport({
    ratio: 1,
  });
  await bell(page).tap();
  const center = page.getByTestId("notifications-popover");
  await expect(center).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("center.png") });
});

test("over the content, the bell and History close the sidebar and open", async ({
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

  const places = await trio(page, HEADER_TRIO);
  await showButton(page).tap();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "open");
  expect(await trio(page, SIDEBAR_TRIO)).toEqual(places);
  await bell(page).tap();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "closed");
  const center = page.getByTestId("notifications-popover");
  await expect(center).toBeVisible();
  await page.touchscreen.tap(820, 380);
  await expect(center).toBeHidden();

  await showButton(page).tap();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "open");
  await strip(page).getByTestId("history-button").tap();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "closed");
});

test("the upright phone's menu starts with the header's three buttons in place", async ({
  page,
}, testInfo) => {
  await open(page, "touch", PHONE_PORTRAIT);
  const places = await trio(page, MENU_TRIO);
  expectTogether(places);
  await page.screenshot({ path: testInfo.outputPath("iphone-upright.png") });

  await page.getByTestId("mobile-nav-trigger").tap();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "open");
  await page.screenshot({ path: testInfo.outputPath("iphone-menu.png") });
  // The panel's travel is whole pixels, so it can rest a half pixel off.
  const over = await trio(page, MENU_OPEN_TRIO);
  over.forEach((place, index) => {
    expect(Math.abs(place[0] - places[index][0])).toBeLessThan(1);
    expect(place.slice(1)).toEqual(places[index].slice(1));
  });
  await page.getByTestId("mobile-nav-close").tap();
  await expect(drawer(page)).toHaveAttribute("data-overlay-surface", "closed");
});
