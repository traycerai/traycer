import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture } from "./support/fixtures.ts";
import { notificationSeedRows } from "./support/notification-seed-rows.ts";

// The notification center, a non-modal popover, closes on a tap anywhere
// beside it on a landscape phone, over a canvas too. On the iOS shell a canvas
// is drawn in a canvas page, a second web view under the app's page, and the
// shell gives each touch to one page by the touch map the app's page sends
// (`CanvasPage.swift`, `target`; `targetAt` below applies the same rule to
// the map the fixture records). A tap the canvas page takes never reaches the
// center's outside-press handling, so while the center is open the map keeps
// the whole canvas for the app's page (`KEEPS_CANVAS_TOUCHES_ATTRIBUTE`).
//
// Drives `src/__tests__/browser/notifications-outside-tap.html`.

interface TouchArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface CanvasTouchMap {
  readonly areas: readonly TouchArea[];
  readonly exclusions: readonly TouchArea[];
}

declare global {
  interface Window {
    __canvasTouchMap?: CanvasTouchMap;
  }
}

test.use({
  viewport: { width: 900, height: 412 },
  hasTouch: true,
  isMobile: true,
});

function contains(area: TouchArea, x: number, y: number): boolean {
  return (
    x >= area.x &&
    x <= area.x + area.width &&
    y >= area.y &&
    y <= area.y + area.height
  );
}

async function targetAt(page: Page, x: number, y: number): Promise<string> {
  const map = await page.evaluate(() => window.__canvasTouchMap);
  if (map === undefined) return "app page";
  return map.areas.some((area) => contains(area, x, y)) &&
    !map.exclusions.some((area) => contains(area, x, y))
    ? "canvas page"
    : "app page";
}

async function openCenter(
  page: Page,
  behind: "canvas" | "chat",
): Promise<Locator> {
  const canvasPage = behind === "canvas" ? "&canvasPage=1" : "";
  await page.goto(
    `${fixture("notifications-outside-tap")}?behind=${behind}${canvasPage}`,
  );
  if (behind === "canvas") {
    await expect
      .poll(() =>
        page.locator("body").getAttribute("data-canvas-drawn-in-page"),
      )
      .toBe("true");
  }
  await page.evaluate(notificationSeedRows);
  const trigger = page.getByTestId("side-strip-inbox");
  await expect(trigger).toBeVisible();
  await trigger.click();
  const center = page.getByTestId("side-strip-inbox-drawer");
  await expect(center).toBeVisible();
  await expect(page.getByTestId("notification-entry")).toHaveCount(2);
  return center;
}

async function pointBeside(
  center: Locator,
  page: Page,
): Promise<{ x: number; y: number }> {
  const box = await center.boundingBox();
  const viewport = page.viewportSize();
  if (box === null || viewport === null)
    throw new Error("notification center has no layout box");
  return {
    x: Math.round((box.x + box.width + viewport.width) / 2),
    y: Math.round(viewport.height / 2),
  };
}

async function touch(
  page: Page,
  point: { x: number; y: number },
): Promise<void> {
  await page.touchscreen.tap(point.x, point.y);
}

test("a tap on the canvas beside the center reaches the app page and closes it, then the canvas takes touches again", async ({
  page,
}) => {
  const center = await openCenter(page, "canvas");
  const point = await pointBeside(center, page);

  // The map is there and keeps the whole stage, so the routing below is the
  // map's and not a missing one's.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const map = window.__canvasTouchMap;
        return map !== undefined && map.areas.length > 0
          ? JSON.stringify(map.exclusions) === JSON.stringify(map.areas)
          : null;
      }),
    )
    .toBe(true);
  await expect.poll(() => targetAt(page, point.x, point.y)).toBe("app page");
  await touch(page, point);
  await expect(center).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(() => window.__canvasTouchMap?.exclusions ?? null),
    )
    .toEqual([]);
  await expect.poll(() => targetAt(page, point.x, point.y)).toBe("canvas page");
});

test("touches inside the center and its filter keep the center open over the canvas", async ({
  page,
}) => {
  const center = await openCenter(page, "canvas");
  const filter = page.getByTestId("notifications-filter-trigger");
  const filterPoint = await centreOf(filter);

  await touch(page, filterPoint);
  await expect(page.getByTestId("notifications-filter-menu")).toBeVisible();
  await expect(center).toBeVisible();
  await touch(page, filterPoint);
  await expect(page.getByTestId("notifications-filter-menu")).toBeHidden();
  await expect(center).toBeVisible();
});

test("a touch beside the center closes it over ordinary chat content", async ({
  page,
}) => {
  const center = await openCenter(page, "chat");
  const point = await pointBeside(center, page);

  await expect.poll(() => targetAt(page, point.x, point.y)).toBe("app page");
  await touch(page, point);
  await expect(center).toBeHidden();
});
