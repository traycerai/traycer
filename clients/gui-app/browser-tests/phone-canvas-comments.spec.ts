import { expect, test, type Page } from "@playwright/test";

import {
  boxOf,
  centreOf,
  chromeLaunchOptions,
  nextFrames,
  type Point,
} from "./support/fixtures.ts";
import {
  KEYBOARD_PX,
  PHONE,
  SIDEWAYS,
  SIDEWAYS_KEYBOARD_PX,
  addNote,
  atRest,
  boxOnScreen,
  canvasBoard,
  centreOfBox,
  dragFinger,
  openFittedCanvas,
  openPhoneArtifact,
  pressBack,
  raiseKeyboard,
} from "./support/phone-artifact.ts";

// Comments on a canvas from a phone, in the real phone tile, on real boards.

test.use({
  viewport: PHONE,
  hasTouch: true,
  isMobile: true,
  actionTimeout: 10_000,
  // Headless Chrome hides scroll bars, and one test needs theirs to take width.
  // Mobile pages draw them over the content either way.
  launchOptions: {
    ...chromeLaunchOptions([]),
    ignoreDefaultArgs: ["--hide-scrollbars"],
  },
});

const UPDATE_BOARD = "1 · Update is ready (today)";
const PHONE_BOARD = "3 · On the phone";
/** Blank canvas under the first board, in the view a canvas opens at. */
const BLANK = { x: 195, y: 800 };

function newComment(page: Page) {
  return page.getByRole("dialog", { name: "New comment" });
}

async function turnCommentsOn(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Comments" }).tap();
}

/** The canvas as it opens: close up on its first board and what is drawn. */
async function openCanvas(page: Page): Promise<void> {
  await openPhoneArtifact(page, "canvas");
  await expect(page.locator(`iframe[title="${UPDATE_BOARD}"]`)).toBeVisible();
  await atRest(canvasBoard(page, "update-ready"));
}

/** A point on an element of the first board. */
async function onElement(page: Page): Promise<Point> {
  return centreOfBox(
    await boxOnScreen(page, UPDATE_BOARD, '[data-tid="aside"]'),
  );
}

async function openFullView(page: Page): Promise<void> {
  await openFittedCanvas(page);
  await canvasBoard(page, "phone").tap();
  await turnCommentsOn(page);
}

async function tapInFullView(page: Page): Promise<void> {
  const on = centreOfBox(
    await boxOnScreen(page, PHONE_BOARD, '[data-tid="button"]'),
  );
  await page.touchscreen.tap(on.x, on.y);
}

test("a tap comments on an element, a drawn item and a blank spot", async ({
  page,
}) => {
  await openCanvas(page);
  await turnCommentsOn(page);
  const update = canvasBoard(page, "update-ready");
  const note = page.locator('.react-flow__node[data-id="note:note"]');
  const element = await onElement(page);

  for (const [point, on] of [
    [element, 'aside "'],
    [await centreOf(note), 'text "Sign-up flow"'],
    [BLANK, "Pinned on canvas"],
  ] as const) {
    await page.touchscreen.tap(point.x, point.y);
    await expect(newComment(page)).toContainText(on);
    expect(await pressBack(page)).toBe(true);
    await expect(newComment(page)).toHaveCount(0);
    await atRest(update);
  }
});

test("a drag, with a finger or a trackpad, moves the canvas and comments on nothing", async ({
  page,
}) => {
  await openCanvas(page);
  await turnCommentsOn(page);
  const update = canvasBoard(page, "update-ready");
  const element = await onElement(page);
  const before = await boxOf(update);
  await dragFinger(page, element, { x: element.x, y: element.y + 100 });
  await expect
    .poll(async () => (await boxOf(update)).y)
    .toBeGreaterThan(before.y + 60);
  await nextFrames(page, 20);
  await expect(newComment(page)).toHaveCount(0);

  // An iPad can have a trackpad.
  await atRest(update);
  const dragged = await boxOf(update);
  await page.mouse.move(195, 200);
  await page.mouse.down();
  await page.mouse.move(195, 120, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(async () => (await boxOf(update)).y)
    .toBeLessThan(dragged.y - 40);
  await nextFrames(page, 20);
  await expect(newComment(page)).toHaveCount(0);
});

test("a finger resting on a board comments on nothing once a second finger lands on the canvas", async ({
  page,
}) => {
  await openCanvas(page);
  await turnCommentsOn(page);
  const element = await onElement(page);
  await page.touchscreen.tap(element.x, element.y);
  await expect(newComment(page)).toBeVisible();
  await pressBack(page);
  await atRest(canvasBoard(page, "update-ready"));

  const touch = await page.context().newCDPSession(page);
  const resting = { ...element, id: 0 };
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [resting],
  });
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [resting, { ...BLANK, id: 1 }],
  });
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await nextFrames(page, 30);
  await expect(newComment(page)).toHaveCount(0);
});

test("what is commented on moves into view above the box and the keyboard", async ({
  page,
}) => {
  await openCanvas(page);
  await turnCommentsOn(page);
  await page.touchscreen.tap(BLANK.x, BLANK.y);
  await expect(newComment(page)).toBeVisible();
  await raiseKeyboard(page, KEYBOARD_PX);

  const spot = page.locator("[data-canvas-commented-spot]");
  await expect
    .poll(async () => {
      const marked = await boxOf(spot);
      return marked.y + marked.height - (await boxOf(newComment(page))).y;
    })
    .toBeLessThanOrEqual(0);
  const stage = page.getByRole("application", { name: "Canvas", exact: true });
  expect((await boxOf(spot)).y).toBeGreaterThanOrEqual((await boxOf(stage)).y);
});

test("a drawn item is brought into view as a whole, wherever on it the tap was", async ({
  page,
}) => {
  await openCanvas(page);
  await turnCommentsOn(page);
  const sticky = page.locator('.react-flow__node[data-id="note:sticky"]');
  const bottom = async (): Promise<number> => {
    const { y, height } = await boxOf(sticky);
    return y + height;
  };
  const { x, y, width } = await boxOf(sticky);
  await page.touchscreen.tap(x + width / 2, y + 30);
  await expect(newComment(page)).toContainText("Payment still needs");
  // The keyboard will push the box up over the item's lower edge.
  expect(await bottom()).toBeGreaterThan(
    (await boxOf(newComment(page))).y - KEYBOARD_PX,
  );
  await raiseKeyboard(page, KEYBOARD_PX);

  await expect
    .poll(async () => (await bottom()) - (await boxOf(newComment(page))).y)
    .toBeLessThanOrEqual(0);
  const stage = page.getByRole("application", { name: "Canvas", exact: true });
  expect((await boxOf(sticky)).y).toBeGreaterThanOrEqual(
    (await boxOf(stage)).y,
  );
});

/** Opens a box low on the canvas, which moves up to show the spot over it. */
async function commentOnBlank(page: Page): Promise<void> {
  const update = canvasBoard(page, "update-ready");
  const placed = (await boxOf(update)).y;
  await page.touchscreen.tap(BLANK.x, BLANK.y);
  await expect(newComment(page)).toBeVisible();
  await raiseKeyboard(page, KEYBOARD_PX);
  await expect
    .poll(async () => (await boxOf(update)).y)
    .toBeLessThan(placed - 100);
  await atRest(update);
}

async function closeComment(page: Page): Promise<void> {
  await pressBack(page);
  await expect(newComment(page)).toHaveCount(0);
  await raiseKeyboard(page, 0);
  await atRest(canvasBoard(page, "update-ready"));
}

test("the canvas goes back to its place when the box closes", async ({
  page,
}) => {
  await openCanvas(page);
  await turnCommentsOn(page);
  const update = canvasBoard(page, "update-ready");
  const placed = (await boxOf(update)).y;

  await commentOnBlank(page);
  await closeComment(page);
  expect((await boxOf(update)).y).toBeCloseTo(placed, 0);
});

test("a canvas the reader has moved stays there when the box closes", async ({
  page,
}) => {
  await openCanvas(page);
  await turnCommentsOn(page);
  const update = canvasBoard(page, "update-ready");
  await commentOnBlank(page);
  const raised = (await boxOf(update)).y;

  await dragFinger(page, { x: 300, y: 250 }, { x: 300, y: 190 });
  await expect
    .poll(async () => (await boxOf(update)).y)
    .toBeLessThan(raised - 30);
  await atRest(update);
  const moved = (await boxOf(update)).y;
  await closeComment(page);
  expect((await boxOf(update)).y).toBeCloseTo(moved, 0);
});

test("somebody else's change to the canvas does not bring back a reader who has moved away", async ({
  page,
}) => {
  await openCanvas(page);
  await turnCommentsOn(page);
  const update = canvasBoard(page, "update-ready");
  await commentOnBlank(page);

  await dragFinger(page, { x: 300, y: 140 }, { x: 300, y: 320 });
  const spot = page.locator("[data-canvas-commented-spot]");
  await expect
    .poll(async () => (await boxOf(spot)).y - (await boxOf(newComment(page))).y)
    .toBeGreaterThan(0);
  await atRest(update);
  const moved = (await boxOf(update)).y;

  await addNote(page, { x: 100, y: 300 });
  await expect(
    page.locator('.react-flow__node[data-id="note:theirs"]'),
  ).toBeVisible();
  await nextFrames(page, 20);
  expect((await boxOf(update)).y).toBeCloseTo(moved, 0);
});

test("in full view the board keeps its size while the box and the keyboard take the height", async ({
  page,
}) => {
  await openFullView(page);
  const board = page.locator(`iframe[title="${PHONE_BOARD}"]`);
  await atRest(board);
  const { width, height } = await boxOf(board);

  await tapInFullView(page);
  await expect(newComment(page)).toBeVisible();
  await raiseKeyboard(page, KEYBOARD_PX);
  // The stage is now far shorter than the board it was fitted to.
  await expect
    .poll(async () => (await boxOf(newComment(page))).y)
    .toBeLessThan(height);
  await atRest(board);

  expect(await boxOf(board)).toMatchObject({ width, height });
});

/** The scroller around the board in full view. */
function fullViewStage(page: Page) {
  return page
    .locator(`iframe[title="${PHONE_BOARD}"]`)
    .evaluateHandle((frame) => {
      let around = frame.parentElement;
      while (around !== null && getComputedStyle(around).overflowY !== "auto")
        around = around.parentElement;
      if (around === null) throw new Error("no scroller around the board");
      return around;
    });
}

// An Android scroll bar takes width from what it scrolls, which one in a mobile
// page in Chrome does not.
test.describe("with a scroll bar that takes width", () => {
  test.use({ isMobile: false });

  test("in full view a scroll bar does not shrink the board", async ({
    page,
  }) => {
    await page.setViewportSize(SIDEWAYS);
    await openFullView(page);
    // Only the stage's bar is to take width: a phone's page has none that does.
    await page.addStyleTag({ content: "html { overflow: hidden }" });
    const board = page.locator(`iframe[title="${PHONE_BOARD}"]`);
    await atRest(board);
    const before = await boxOf(board);

    await tapInFullView(page);
    await expect(newComment(page)).toBeVisible();
    await raiseKeyboard(page, SIDEWAYS_KEYBOARD_PX);
    await expect
      .poll(async () => (await boxOf(newComment(page))).y)
      .toBeLessThan(before.y + before.height);
    await atRest(board);

    const after = await boxOf(board);
    expect(after.width).toBeCloseTo(before.width, 0);
    expect(after.height).toBeCloseTo(before.height, 0);
    // The stage scrolls, and its bar has taken width.
    const stage = await fullViewStage(page);
    const { scrolls, barWidth } = await stage.evaluate((element) => ({
      scrolls: element.scrollHeight > element.clientHeight,
      barWidth: element.offsetWidth - element.clientWidth,
    }));
    expect(scrolls).toBe(true);
    expect(barWidth).toBeGreaterThan(0);
  });
});

test("in full view, what is commented on stays in view when the board takes another size", async ({
  page,
}) => {
  await page.setViewportSize(SIDEWAYS);
  await openFullView(page);
  const board = page.locator(`iframe[title="${PHONE_BOARD}"]`);
  await atRest(board);
  await tapInFullView(page);
  await expect(newComment(page)).toBeVisible();
  await atRest(board);
  const { width } = await boxOf(board);

  // By key: a press outside the box, on the menu too, would close it.
  await page.getByRole("button", { name: "More actions" }).press("Enter");
  await page.getByRole("menuitemradio", { name: "Fill width" }).press("Enter");
  await expect(newComment(page)).toBeVisible();
  await expect
    .poll(async () => (await boxOf(board)).width)
    .toBeGreaterThan(width * 2);

  const commented = () => boxOnScreen(page, PHONE_BOARD, '[data-tid="button"]');
  const stage = await fullViewStage(page);
  const top = () =>
    stage.evaluate((element) => element.getBoundingClientRect().top);
  await expect
    .poll(async () => (await commented()).y - (await top()))
    .toBeGreaterThanOrEqual(0);
  await expect
    .poll(async () => {
      const { y, height } = await commented();
      return y + height - (await boxOf(newComment(page))).y;
    })
    .toBeLessThanOrEqual(0);
});

test("in full view a tap beside the board opens no box", async ({ page }) => {
  // A wide board, which leaves blank room under it in full view.
  await openFittedCanvas(page);
  await canvasBoard(page, "update-ready").tap();
  await turnCommentsOn(page);
  const board = page.locator(`iframe[title="${UPDATE_BOARD}"]`);
  await atRest(board);
  const { y, height } = await boxOf(board);
  const beside = { x: PHONE.width / 2, y: y + height + 100 };
  expect(beside.y).toBeLessThan(PHONE.height);

  await page.touchscreen.tap(beside.x, beside.y);
  await nextFrames(page, 30);
  await expect(newComment(page)).toHaveCount(0);

  // A tap on the board does open one.
  await page.touchscreen.tap(beside.x, y + height / 2);
  await expect(newComment(page)).toBeVisible();
});

test("Escape on full view's toolbar asks about the open comment before anything closes", async ({
  page,
}) => {
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  await openFullView(page);
  await tapInFullView(page);
  const text = newComment(page).locator('[contenteditable="true"]');
  await text.fill("keep me");

  const back = page.getByRole("button", { name: "Back to canvas" });
  await back.focus();
  await page.keyboard.press("Escape");

  await expect
    .poll(() => asked)
    .toEqual(["Discard this comment draft? Unsaved text will be lost."]);
  await expect(text).toHaveText("keep me");
  await expect(back).toBeVisible();
});

test("nothing on a phone's canvas can be edited", async ({ page }) => {
  await openCanvas(page);
  const update = canvasBoard(page, "update-ready");
  const note = page.locator('.react-flow__node[data-id="note:note"]');
  const apart = async () => (await boxOf(update)).y - (await boxOf(note)).y;

  const written = await centreOf(note);
  await page.touchscreen.tap(written.x, written.y);
  await page.touchscreen.tap(written.x, written.y);
  await nextFrames(page, 10);
  await expect(page.getByRole("textbox", { name: "Title text" })).toHaveCount(
    0,
  );

  const gap = await apart();
  const element = await onElement(page);
  const before = await boxOf(update);
  await dragFinger(page, element, { x: element.x, y: element.y + 100 });
  // The whole canvas moves, not the board on it.
  await expect
    .poll(async () => (await boxOf(update)).y)
    .toBeGreaterThan(before.y + 60);
  await atRest(update);
  expect(await apart()).toBeCloseTo(gap, 0);
  await expect(page.getByRole("button", { name: "Rectangle (R)" })).toHaveCount(
    0,
  );

  await turnCommentsOn(page);
  const again = await onElement(page);
  await page.touchscreen.tap(again.x, again.y);
  await page.touchscreen.tap(again.x, again.y);
  await expect(newComment(page)).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Edit element text" }),
  ).toHaveCount(0);
});
