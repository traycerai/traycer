import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { notificationSeedRows } from "./support/notification-seed-rows.ts";

// The notification center opens from the bell at the top of the left side
// strip and reaches toward the content. In a narrow desktop window the room
// beside it is less than the width it is drawn at, so it ran past the window's
// right edge and cut off the rows' ages and the header's Settings gear. The
// real header, strip and bell are mounted by the `app-column-top` fixture; the
// rows are the real feed store's.

const WINDOW_HEIGHT = 800;

/** Loads the strip in a window `width` wide with two unread rows in the feed, and opens the center. */
async function openCenter(page: Page, width: number): Promise<Locator> {
  await page.setViewportSize({ width, height: WINDOW_HEIGHT });
  await page.goto(`${fixture("app-column-top")}?placement=left&account=1`);
  const control = page.getByTestId("notifications-bell");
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

for (const width of [390, 320]) {
  test(`keeps the notification center, its Settings gear and a row's age inside a ${String(width)}px window`, async ({
    page,
  }) => {
    const shell = await openCenter(page, width);

    expect(await rightEdgeOf(shell)).toBeLessThanOrEqual(width);
    const gear = page.getByTestId("notifications-open-settings");
    await expect(gear).toBeVisible();
    expect(await rightEdgeOf(gear)).toBeLessThanOrEqual(width);
    const age = page.getByTestId("notification-timestamp").first();
    await expect(age).toBeVisible();
    expect(await rightEdgeOf(age)).toBeLessThanOrEqual(width);
  });
}
