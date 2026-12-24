import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { notificationSeedRows } from "./support/notification-seed-rows.ts";

// The notification center opens from the bell at the top of the left side
// strip and reaches toward the content, and the strip's Notifications drawer
// opens beside the strip. In a narrow desktop window the room beside either is
// less than the width it is drawn at, so each ran past the window's right edge
// and cut off the rows' ages and the header's Settings gear. The real header,
// strip, bell and drawer are mounted by the `app-column-top` fixture; the rows
// are the real feed store's.

const WINDOW_HEIGHT = 800;

interface Surface {
  readonly name: string;
  /** The fixture page that draws the control, and its query. */
  readonly page: string;
  readonly query: string;
  /** The control that opens it. */
  readonly trigger: string;
  /** Window widths, in px, below the room its width wants beside its column. */
  readonly windows: readonly number[];
}

/** Loads the strip in a window `width` wide with two unread rows in the feed, and opens `surface`. */
async function openSurface(
  page: Page,
  width: number,
  surface: Surface,
): Promise<Locator> {
  await page.setViewportSize({ width, height: WINDOW_HEIGHT });
  await page.goto(`${fixture(surface.page)}${surface.query}`);
  const control = page.getByTestId(surface.trigger);
  await expect(control).toBeVisible();
  await page.evaluate(notificationSeedRows);
  await control.click();
  const shell = page.getByTestId("notifications-popover");
  await expect(shell).toBeVisible();
  await expect(page.getByTestId("notification-entry")).toHaveCount(2);
  // The popper places the content and Radix measures the room beside the
  // column over the next frames.
  await nextFrames(page, 3);
  return shell;
}

async function rightEdgeOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return box.x + box.width;
}

// The strip draws its Notifications row, which opens the drawer, only in the
// phone shell's strip form; the `notifications-drawer-narrow` fixture mounts
// that row on its own. The bell is in the strip's top controls of the desktop
// window, which `app-column-top` draws whole.
//
// The drawer overflows the window's far edge below about 444px beside the rail
// (60px) and about 624px beside the expanded strip (240px).
const SURFACES: readonly Surface[] = [
  {
    name: "notification center",
    page: "app-column-top",
    query: "?placement=left&account=1",
    trigger: "notifications-bell",
    windows: [390, 320],
  },
  {
    name: "Notifications drawer beside the strip's rail",
    page: "notifications-drawer-narrow",
    query: "?variant=collapsed",
    trigger: "side-strip-inbox",
    windows: [390, 320],
  },
  {
    name: "Notifications drawer beside the expanded strip",
    page: "notifications-drawer-narrow",
    query: "?variant=expanded",
    trigger: "side-strip-inbox",
    windows: [560],
  },
];

for (const surface of SURFACES) {
  for (const width of surface.windows) {
    test(`keeps the ${surface.name}, its Settings gear and a row's age inside a ${String(width)}px window`, async ({
      page,
    }) => {
      const shell = await openSurface(page, width, surface);

      expect(await rightEdgeOf(shell)).toBeLessThanOrEqual(width);
      const gear = page.getByTestId("notifications-open-settings");
      await expect(gear).toBeVisible();
      expect(await rightEdgeOf(gear)).toBeLessThanOrEqual(width);
      const age = page.getByTestId("notification-timestamp").first();
      await expect(age).toBeVisible();
      expect(await rightEdgeOf(age)).toBeLessThanOrEqual(width);
    });
  }
}

test("opens notification filters away from the feed and keeps the active mark", async ({
  page,
}) => {
  const shell = await openSurface(page, 1440, SURFACES[0]);
  const separator = page.getByTestId("notifications-clear-separator");
  await expect(separator).toBeVisible();
  const [markBox, separatorBox, clearBox] = await Promise.all([
    page.getByTestId("notifications-mark-all-read").boundingBox(),
    separator.boundingBox(),
    page.getByTestId("notifications-clear-all").boundingBox(),
  ]);
  if (markBox === null || separatorBox === null || clearBox === null)
    throw new Error("Missing notification toolbar geometry");
  expect(separatorBox.x).toBeGreaterThanOrEqual(markBox.x + markBox.width);
  expect(separatorBox.x + separatorBox.width).toBeLessThanOrEqual(clearBox.x);
  const trigger = page.getByTestId("notifications-filter-trigger");
  await trigger.click();
  const menu = page.getByTestId("notifications-filter-menu");
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute("data-side", "right");
  const shellBox = await shell.boundingBox();
  const menuBox = await menu.boundingBox();
  if (shellBox === null || menuBox === null)
    throw new Error("Missing menu box");
  expect(menuBox.x).toBeGreaterThanOrEqual(shellBox.x + shellBox.width - 20);
  await page.screenshot({
    path: test.info().outputPath("notification-filter-open.png"),
  });
  await menu.getByTestId("notifications-filter-unread-only").click();
  await page.keyboard.press("Escape");
  await expect(
    page.getByTestId("notifications-filter-active-dot"),
  ).toBeVisible();
  await page.screenshot({
    path: test.info().outputPath("notification-filter.png"),
  });
  await page.emulateMedia({ forcedColors: "active" });
  const dot = page.getByTestId("notifications-filter-active-dot");
  await expect(dot).toBeVisible();
  expect(
    await dot.evaluate((element) => getComputedStyle(element).borderStyle),
  ).not.toBe("none");
  await page.screenshot({
    path: test.info().outputPath("notification-filter-forced-colors.png"),
  });
});

test("places filters outside the feed for top, left and right layouts", async ({
  page,
}) => {
  for (const placement of ["top", "left", "right"] as const) {
    const shell = await openSurface(page, 960, {
      name: placement,
      page: "app-column-top",
      query: `?placement=${placement}&account=1`,
      trigger: "notifications-bell",
      windows: [960],
    });
    const trigger = page.getByTestId("notifications-filter-trigger");
    await trigger.click();
    const menu = page.getByTestId("notifications-filter-menu");
    await expect(menu).toBeVisible();
    await nextFrames(page, 2);
    const [feedBox, menuBox] = await Promise.all([
      shell.boundingBox(),
      menu.boundingBox(),
    ]);
    if (feedBox === null || menuBox === null)
      throw new Error("Missing feed or filter menu");
    expect(menuBox.x).toBeGreaterThanOrEqual(0);
    if (placement === "top") expect(menuBox.y).toBeGreaterThanOrEqual(55);
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(960);
    expect(
      menuBox.x + menuBox.width <= feedBox.x + 1 ||
        menuBox.x >= feedBox.x + feedBox.width - 1,
    ).toBe(true);
    await page.screenshot({
      path: test.info().outputPath(`notifications-filter-${placement}.png`),
      animations: "disabled",
    });
    const unread = menu.getByTestId("notifications-filter-unread-only");
    if ((await unread.getAttribute("aria-checked")) !== "true")
      await unread.click();
    await page.keyboard.press("Escape");
    await trigger.focus();
    await expect(trigger).toHaveAccessibleDescription("Filters active");
  }
});

test("reserves feed space when a narrow top filter cannot fit beside it", async ({
  page,
}) => {
  const shell = await openSurface(page, 800, {
    name: "top",
    page: "app-column-top",
    query: "?placement=top&account=1",
    trigger: "notifications-bell",
    windows: [800],
  });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "20px";
  });
  const trigger = page.getByTestId("notifications-filter-trigger");
  await trigger.click();
  const menu = page.getByTestId("notifications-filter-menu");
  await expect(menu).toBeVisible();
  await nextFrames(page, 4);
  await expect(menu).toHaveAttribute("data-side", /^(top|bottom)$/);
  await expect
    .poll(() =>
      shell.evaluate((element) =>
        Number.parseFloat(
          element.style.getPropertyValue("--notification-filter-space"),
        ),
      ),
    )
    .toBeGreaterThan(0);
  const scroll = page.getByTestId("notifications-feed-scrollport");
  const [menuBox, scrollBox] = await Promise.all([
    menu.boundingBox(),
    scroll.boundingBox(),
  ]);
  if (menuBox === null || scrollBox === null)
    throw new Error("Missing filter or feed");
  expect(menuBox.x).toBeGreaterThanOrEqual(0);
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(800);
  expect(scrollBox.y).toBeGreaterThanOrEqual(menuBox.y + menuBox.height - 1);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect
    .poll(() =>
      shell.evaluate((element) =>
        element.style.getPropertyValue("--notification-filter-space"),
      ),
    )
    .toBe("");
});

test("short top notification filters leave the feed and footer usable", async ({
  page,
}) => {
  const shell = await openSurface(page, 800, {
    name: "top",
    page: "app-column-top",
    query: "?placement=top&account=1&host=1&viewer=1",
    trigger: "notifications-bell",
    windows: [800],
  });
  await page.evaluate(
    notificationSeedRows.replace(
      "recent: { entries, nextCursor: null }",
      "recent: { entries, nextCursor: { kind: 'chronological', updatedAt: now - 1000000, id: 'next-page' } }",
    ),
  );
  await page.setViewportSize({ width: 800, height: 400 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "20px";
  });
  await nextFrames(page, 4);
  const trigger = page.getByTestId("notifications-filter-trigger");
  await trigger.click();
  const menu = page.getByTestId("notifications-filter-menu");
  await expect(menu).toBeVisible();
  await nextFrames(page, 5);
  const scroll = page.getByTestId("notifications-feed-scrollport");
  const footer = page.getByTestId("notifications-load-older");
  await expect(footer).toBeVisible();
  const [menuBox, scrollBox, shellBox, footerBox] = await Promise.all([
    menu.boundingBox(),
    scroll.boundingBox(),
    shell.boundingBox(),
    footer.boundingBox(),
  ]);
  if (!menuBox || !scrollBox || !shellBox || !footerBox)
    throw new Error("Missing notification bounds");
  expect(scrollBox.height).toBeGreaterThanOrEqual(60);
  expect(scrollBox.y).toBeGreaterThanOrEqual(menuBox.y + menuBox.height - 1);
  const firstRow = await page
    .getByTestId("notification-entry")
    .first()
    .boundingBox();
  if (firstRow === null) throw new Error("Missing notification row");
  expect(
    Math.min(scrollBox.y + scrollBox.height, firstRow.y + firstRow.height) -
      Math.max(scrollBox.y, firstRow.y),
  ).toBeGreaterThanOrEqual(20);
  expect(footerBox.y + footerBox.height).toBeLessThanOrEqual(
    shellBox.y + shellBox.height + 1,
  );
  await page.screenshot({
    path: test.info().outputPath("short-notification-filter.png"),
    animations: "disabled",
  });
  await menu.getByTestId("notifications-filter-unread-only").click();
  await menu.getByTestId("notifications-filter-unread-only").click();
  await page.keyboard.press("End");
  const lastCategory = menu.getByTestId("notifications-filter-category-system");
  await expect(lastCategory).toBeFocused();
  await page.keyboard.press("Space");
  await expect(lastCategory).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Space");
  await expect(lastCategory).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("filter keeps some feed visible in a 300px-high window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 300 });
  await page.goto(
    `${fixture("app-column-top")}?placement=top&account=1&host=1&viewer=1`,
  );
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "20px";
  });
  await page.evaluate(
    notificationSeedRows.replace(
      "recent: { entries, nextCursor: null }",
      "recent: { entries, nextCursor: { kind: 'chronological', updatedAt: now - 1000000, id: 'next-page' } }",
    ),
  );
  await page.getByTestId("notifications-bell").click();
  const shell = page.getByTestId("notifications-popover");
  await expect(shell).toBeVisible();
  await expect(page.getByTestId("notifications-load-older")).toBeVisible();
  await page.getByTestId("notifications-filter-trigger").click();
  const menu = page.getByTestId("notifications-filter-menu");
  await expect(menu).toBeVisible();
  await nextFrames(page, 5);
  const [menuBox, scrollBox, shellBox, footerBox] = await Promise.all([
    menu.boundingBox(),
    page.getByTestId("notifications-feed-scrollport").boundingBox(),
    shell.boundingBox(),
    page.getByTestId("notifications-load-older").boundingBox(),
  ]);
  if (!menuBox || !scrollBox || !shellBox || !footerBox)
    throw new Error("Missing notification bounds");
  expect(scrollBox.height).toBeGreaterThan(0);
  expect(scrollBox.y).toBeGreaterThanOrEqual(menuBox.y + menuBox.height - 1);
  expect(footerBox.y + footerBox.height).toBeLessThanOrEqual(
    shellBox.y + shellBox.height + 1,
  );
});
