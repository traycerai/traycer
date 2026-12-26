import { expect, test, type Page } from "@playwright/test";

import {
  callControl,
  expectEndReachesDriver,
  startCall,
  UNDRAWN_CHAT,
} from "./support/call.ts";
import { boxOf, centreOf, nextFrames } from "./support/fixtures.ts";
import {
  PHONE,
  SIDEWAYS,
  boxOnScreen,
  canvasBoard,
  centreOfBox,
  dragFinger,
  openFittedCanvas,
  pinchOpen,
  pressBack,
} from "./support/phone-artifact.ts";

// A canvas on a phone, in the real phone tile: its one row, what a finger does
// to a board, and full view.

test.use({
  viewport: PHONE,
  hasTouch: true,
  isMobile: true,
  actionTimeout: 10_000,
});

const UPDATE_BOARD = "1 · Update is ready (today)";
const PHONE_BOARD = "3 · On the phone";

function canvasRow(page: Page) {
  return page.getByRole("toolbar", { name: "Canvas controls" });
}

function boardRow(page: Page) {
  return page.getByRole("toolbar", { name: "Board controls" });
}

test("a tap on a board opens it in full view", async ({ page }) => {
  await openFittedCanvas(page);
  await canvasBoard(page, "update-ready").tap();
  await expect(boardRow(page)).toContainText(UPDATE_BOARD);
  await boardRow(page).getByRole("button", { name: "Back to canvas" }).tap();
  await expect(canvasRow(page)).toBeVisible();
});

test("Play over a board plays it on the canvas and opens no full view", async ({
  page,
}) => {
  await openFittedCanvas(page);
  await page
    .getByRole("button", { name: `Play ${UPDATE_BOARD} on canvas` })
    .tap();
  // The playing board takes the keyboard, which presses on it.
  await expect(page.locator(`iframe[title="${UPDATE_BOARD}"]`)).toBeFocused();
  await nextFrames(page, 4);
  await expect(boardRow(page)).toHaveCount(0);
});

test("a drag or a pinch that starts on a board moves the canvas and opens no full view", async ({
  page,
}) => {
  await openFittedCanvas(page);
  const update = canvasBoard(page, "update-ready");
  const before = await boxOf(update);
  const centre = await centreOf(update);
  await dragFinger(page, centre, { x: centre.x, y: centre.y + 120 });
  await expect
    .poll(async () => (await boxOf(update)).y)
    .toBeGreaterThan(before.y + 60);
  await nextFrames(page, 4);
  await expect(boardRow(page)).toHaveCount(0);

  const { width } = await boxOf(update);
  await pinchOpen(page, await centreOf(update));
  await expect
    .poll(async () => (await boxOf(update)).width)
    .toBeGreaterThan(width * 1.5);
  await nextFrames(page, 4);
  await expect(boardRow(page)).toHaveCount(0);
});

test("a tap that closes a list over the canvas does not also open the board under it", async ({
  page,
}) => {
  await openFittedCanvas(page);
  const point = await centreOf(canvasBoard(page, "update-ready"));

  for (const [opener, role] of [
    ["Pages", "dialog"],
    ["More actions", "menu"],
  ] as const) {
    await page.getByRole("button", { name: opener }).tap();
    const list = page.getByRole(role);
    await expect(list).toBeVisible();
    // Beside the list, on the board.
    const listBox = await boxOf(list);
    expect(point.y).toBeGreaterThan(listBox.y + listBox.height);

    await page.touchscreen.tap(point.x, point.y);
    await expect(list).toHaveCount(0);
    await nextFrames(page, 4);
    await expect(boardRow(page)).toHaveCount(0);
  }

  await page.touchscreen.tap(point.x, point.y);
  await expect(boardRow(page)).toContainText(UPDATE_BOARD);
});

test("the phone's Back answers an open comment, then leaves full view", async ({
  page,
}) => {
  await openFittedCanvas(page);
  await canvasBoard(page, "phone").tap();
  await boardRow(page).getByRole("button", { name: "Comments" }).tap();
  const on = centreOfBox(
    await boxOnScreen(page, PHONE_BOARD, '[data-tid="button"]'),
  );
  await page.touchscreen.tap(on.x, on.y);
  const comment = page.getByRole("dialog", { name: "New comment" });
  await expect(comment).toBeVisible();

  expect(await pressBack(page)).toBe(true);
  await expect(comment).toHaveCount(0);
  await expect(boardRow(page)).toContainText(PHONE_BOARD);

  expect(await pressBack(page)).toBe(true);
  await expect(canvasRow(page)).toBeVisible();
  await expect(boardRow(page)).toHaveCount(0);
});

test("full view takes a phone's whole screen, held either way", async ({
  page,
}) => {
  await openFittedCanvas(page);
  const header = page.getByRole("banner");
  const tileName = page.getByText("What's New — design", { exact: true });
  await expect(header).toBeVisible();
  await expect(tileName).toBeVisible();

  await canvasBoard(page, "phone").tap();
  for (const held of [PHONE, SIDEWAYS]) {
    await page.setViewportSize(held);
    await expect(boardRow(page)).toBeVisible();
    await expect(header).toHaveCount(0);
    await expect(tileName).toBeHidden();
  }

  await page.setViewportSize(PHONE);
  await boardRow(page).getByRole("button", { name: "Back to canvas" }).tap();
  await expect(header).toBeVisible();
  await expect(tileName).toBeVisible();
});

test("full view stays in its pane on a screen wider than a phone's", async ({
  page,
}) => {
  await openFittedCanvas(page);
  await canvasBoard(page, "phone").tap();
  await expect(boardRow(page)).toBeVisible();

  // An iPad, or a phone unfolded.
  await page.setViewportSize({ width: 1180, height: 820 });
  await expect(page.getByRole("banner")).toBeVisible();
  await expect(
    page.getByText("What's New — design", { exact: true }),
  ).toBeVisible();
  await expect(boardRow(page)).toBeVisible();
});

test("a call keeps its row over a board in full view, clear of the board's own row", async ({
  page,
}) => {
  await openFittedCanvas(page);
  await canvasBoard(page, "update-ready").tap();
  await expect(boardRow(page)).toContainText(UPDATE_BOARD);
  await startCall(page, "CI bot", UNDRAWN_CHAT);

  for (const held of [PHONE, SIDEWAYS]) {
    await page.setViewportSize(held);
    await expect(callControl(page)).toHaveAttribute("data-place", "row");
    await nextFrames(page, 4);
    await expectEndReachesDriver(page);
    const row = await boxOf(callControl(page));
    const controls = boardRow(page).getByRole("button");
    await expect(
      boardRow(page).getByRole("button", { name: "Back to canvas" }),
    ).toBeVisible();
    await expect(
      boardRow(page).getByRole("button", { name: "More actions" }),
    ).toBeVisible();
    for (const control of await controls.all()) {
      const box = await boxOf(control);
      const apart =
        box.x >= row.x + row.width ||
        row.x >= box.x + box.width ||
        box.y >= row.y + row.height ||
        row.y >= box.y + box.height;
      expect(apart, await control.ariaSnapshot()).toBe(true);
    }
  }
});
