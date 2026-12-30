import { expect, test, type Page } from "@playwright/test";

import {
  apart,
  expectPointing,
  IN_VIEW,
  lineSays,
} from "./support/comment-line.ts";
import {
  boxOf,
  fixture,
  wheelsDelivered,
  type Box,
} from "./support/fixtures.ts";
import {
  serveArtifactFiles,
  type ServedFile,
} from "./support/serve-artifacts.ts";

// Browser regression: Send to, from the comment box on a canvas, photographs
// only what shows of the element in the canvas's pane, never what lies beside
// it. When none of it shows, the card still goes, without a picture. Layout
// decides all of it: where a board is after a pan, and the pixels photographed.
//
// The canvas opens at a fixed zoom with its first board in view, and takes up to
// 80px of a wheel event whole, so a pan moves it an exact distance.

test.use({ viewport: { width: 1400, height: 900 }, actionTimeout: 10_000 });

const PAN_STEP = 80;
/** Puts the second board where the first opened, and the first out of sight. */
const TO_LOOKALIKE = -1200;
/** Takes the first board's element wholly under the right panel. */
const UNDER_PANEL = 640;
/** Takes it across the pane's right edge. */
const ACROSS_EDGE = 480;
const COMMENT = "This looks like a profile.";

interface ProbeWindow extends Window {
  __sendProbe?: {
    readonly serve: (url: string) => Promise<ServedFile>;
    readonly captures: () => readonly {
      readonly rect: Box;
      readonly base64: string;
    }[];
    readonly cards: (chatId: string) => readonly {
      readonly imageHash: string | null;
      readonly board: string | null;
    }[];
  };
}

const commentBox = (page: Page) =>
  page.getByRole("dialog", { name: "New comment" });

const boardFrame = (page: Page, board: string) =>
  page.locator(`iframe[title="${board}"]`);

/** The outlines a board shows: under the pointer, and on the selected element. */
const outlines = (page: Page, board: string) =>
  page
    .locator(`.react-flow__node[data-id="board:boards/${board}.html"]`)
    .locator("[data-canvas-selection-outline]");

const selected = (page: Page, board: string) =>
  outlines(page, board).and(page.locator(".ring-1"));

async function open(page: Page, query: string): Promise<void> {
  // The window capture the fixture's bridge asks for: the real pixels.
  await page.exposeFunction("__photograph", async (rect: Box) =>
    (await page.screenshot({ clip: rect })).toString("base64"),
  );
  await serveArtifactFiles(page, (url) =>
    page.evaluate(
      (requested) => (window as ProbeWindow).__sendProbe?.serve(requested),
      url,
    ),
  );
  await page.goto(`${fixture("canvas-send-picture")}${query}`);
  await expect(
    page.locator("iframe").first().contentFrame().locator("section"),
  ).toBeVisible();
}

/** A board's element on screen: the board is drawn scaled. */
async function elementOnScreen(page: Page, board: string): Promise<Box> {
  const drawn = await boxOf(boardFrame(page, board));
  const scale = drawn.width / 960;
  return {
    x: drawn.x + 238 * scale,
    y: drawn.y + 256 * scale,
    width: 583 * scale,
    height: 200 * scale,
  };
}

async function pressElement(page: Page, board: string): Promise<void> {
  const element = await elementOnScreen(page, board);
  await page.mouse.click(
    element.x + element.width / 2,
    element.y + element.height / 2,
  );
}

/** Turns Comment on, presses the first board's element and writes about it. */
async function commentOnElement(page: Page): Promise<void> {
  await page
    .getByRole("toolbar", { name: "Canvas view" })
    .getByRole("button", { name: /comment/i })
    .click();
  // A board's page is drawn a moment before its frame answers a press. A press
  // that is only slow must not be repeated: its late answer would reopen the
  // box under the typing.
  await expect(async () => {
    await pressElement(page, "first");
    await expect(commentBox(page)).toBeVisible({ timeout: 3000 });
  }).toPass();
  const field = commentBox(page).getByRole("textbox");
  await expect(field).toBeFocused();
  await page.keyboard.insertText(COMMENT);
  await expect(field).toHaveText(COMMENT);
}

/** Moves the canvas's content right and down by these many pixels. */
async function panBy(page: Page, right: number, down: number): Promise<void> {
  const content = () =>
    page.locator(".react-flow__viewport").evaluate((element) => {
      const moved = new DOMMatrix(getComputedStyle(element).transform);
      return { x: moved.e, y: moved.f };
    });
  const before = await content();
  const events = Math.ceil(
    Math.max(Math.abs(right), Math.abs(down)) / PAN_STEP,
  );
  // Over the canvas, above the boards.
  await page.mouse.move(600, 100);
  await wheelsDelivered(
    page,
    Array.from({ length: events }, () => ({
      deltaX: -right / events,
      deltaY: -down / events,
    })),
    0,
  );
  await expect
    .poll(async () => {
      const after = await content();
      return Math.max(
        Math.abs(after.x - before.x - right),
        Math.abs(after.y - before.y - down),
      );
    })
    .toBeLessThan(1);
}

async function send(page: Page): Promise<void> {
  await commentBox(page)
    .getByRole("button", { name: /^Send to/ })
    .click();
}

/** What has reached the window's capture and the first bot's message box. */
function sent(page: Page) {
  return page.evaluate(() => {
    const probe = (window as ProbeWindow).__sendProbe;
    if (probe === undefined) throw new Error("the fixture has no probe");
    return { captures: probe.captures(), cards: probe.cards("send-chat") };
  });
}

/** The box closes, which it does only on a send that worked. */
async function expectSent(page: Page): Promise<void> {
  await expect(commentBox(page)).toBeHidden();
  await expect(page.getByTestId("browser-annotation-card")).toHaveCount(1);
}

/** One card about the first board went, and no picture was asked for. */
async function expectSentWithoutPicture(page: Page): Promise<void> {
  await expectSent(page);
  expect(await sent(page)).toEqual({
    captures: [],
    cards: [{ imageHash: null, board: "boards/first.html" }],
  });
}

/** How many pixels of a picture have the right panel's colour. */
function panelPixels(page: Page, base64: string): Promise<number> {
  return page.evaluate(async (png) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const context = new OffscreenCanvas(image.width, image.height).getContext(
      "2d",
    );
    if (context === null) throw new Error("no 2d context");
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    let count = 0;
    // The fixture's right panel is magenta, which no board is.
    for (let at = 0; at < data.length; at += 4)
      if (data[at] === 255 && data[at + 1] === 0 && data[at + 2] === 255)
        count += 1;
    return count;
  }, base64);
}

test("an element wholly under the side panel is sent without a picture", async ({
  page,
}) => {
  await open(page, "");
  await commentOnElement(page);
  await panBy(page, UNDER_PANEL, 0);
  const pane = await boxOf(page.locator("[data-fixture-pane]"));
  expect((await elementOnScreen(page, "first")).x).toBeGreaterThan(
    pane.x + pane.width,
  );

  await send(page);

  await expectSentWithoutPicture(page);
});

test("an element across the pane's edge is photographed only as far as the pane goes", async ({
  page,
}) => {
  await open(page, "");
  await commentOnElement(page);
  await panBy(page, ACROSS_EDGE, 0);
  const pane = await boxOf(page.locator("[data-fixture-pane]"));
  const paneRight = pane.x + pane.width;
  const element = await elementOnScreen(page, "first");
  expect(element.x).toBeLessThan(paneRight);
  expect(element.x + element.width).toBeGreaterThan(paneRight);

  await send(page);

  await expectSent(page);
  await expect(
    page.getByTestId("browser-annotation-card").locator("img"),
  ).toHaveCount(1);
  const { captures } = await sent(page);
  expect(captures).toHaveLength(1);
  const [{ rect, base64 }] = captures;
  expect({
    insidePane:
      rect.x >= pane.x &&
      rect.y >= pane.y &&
      rect.x + rect.width <= paneRight &&
      rect.y + rect.height <= pane.y + pane.height,
    panelPixels: await panelPixels(page, base64),
  }).toEqual({ insidePane: true, panelPixels: 0 });
});

test("an element panned out of view, a lookalike in its place, is sent without a picture", async ({
  page,
}) => {
  await open(page, "");
  await commentOnElement(page);
  await panBy(page, TO_LOOKALIKE, 0);
  await expect(boardFrame(page, "lookalike")).toBeVisible();

  await send(page);

  await expectSentWithoutPicture(page);
});

// Panned to where the first board was, the second shows an element that looks
// the same, and the box comes to rest right under it.
test("says its element is out of view, and points away from the lookalike it rests under", async ({
  page,
}) => {
  await open(page, "");
  await commentOnElement(page);
  expect(await lineSays(commentBox(page))).toEqual(IN_VIEW);

  await panBy(page, TO_LOOKALIKE, 0);

  // The first board is off to the left.
  await expectPointing(commentBox(page), -90);
  const copy = await elementOnScreen(page, "lookalike");
  const box = await boxOf(commentBox(page));
  expect(box.y - (copy.y + copy.height)).toBeCloseTo(8, 0);
  expect(box.x).toBeLessThan(copy.x + copy.width);
  const { arrow } = await lineSays(commentBox(page));
  const toCopy =
    (Math.atan2(
      copy.x + copy.width / 2 - (box.x + box.width / 2),
      box.y + box.height / 2 - (copy.y + copy.height / 2),
    ) *
      180) /
    Math.PI;
  expect(apart(arrow ?? Number.NaN, toCopy)).toBeGreaterThan(90);
});

test("after a declined press on a lookalike, a kept draft still sends its own element, without a picture", async ({
  page,
}) => {
  await open(page, "");
  await commentOnElement(page);
  await panBy(page, TO_LOOKALIKE, 0);
  // A board's page answers a press once it answers the pointer, which the
  // outline under the pointer shows.
  await expect(async () => {
    const element = await elementOnScreen(page, "lookalike");
    await page.mouse.move(element.x + element.width / 2, element.y + 1);
    await page.mouse.move(
      element.x + element.width / 2,
      element.y + element.height / 2,
    );
    await expect(outlines(page, "lookalike")).toBeVisible({ timeout: 1000 });
  }).toPass();
  // "Discard this comment draft?", declined.
  let asked = 0;
  page.on("dialog", (dialog) => {
    asked += 1;
    void dialog.dismiss();
  });

  await pressElement(page, "lookalike");

  await expect.poll(() => asked).toBe(1);
  await expect(selected(page, "first")).toHaveCount(1);
  await expect(selected(page, "lookalike")).toHaveCount(0);
  await expect(commentBox(page).getByRole("textbox")).toHaveText(COMMENT);

  await send(page);

  await expectSentWithoutPicture(page);
  expect(asked).toBe(1);
});

test("on a raised canvas, the picture ends inside the panel's round corner", async ({
  page,
}) => {
  await open(page, "");
  await page.getByRole("button", { name: "Expand", exact: true }).click();
  await expect(page.locator('dialog[aria-modal="true"]')).toBeVisible();
  // The first rounded box around the canvas is the raised panel.
  const panel = await page
    .locator("[data-canvas-surface]")
    .evaluate((canvas) => {
      let box = canvas.parentElement;
      while (
        box !== null &&
        getComputedStyle(box).borderBottomRightRadius === "0px"
      )
        box = box.parentElement;
      if (box === null) throw new Error("no rounded panel around the canvas");
      const { right, bottom } = box.getBoundingClientRect();
      const radius = getComputedStyle(box).borderBottomRightRadius;
      return { right, bottom, radius: Number.parseFloat(radius) };
    });
  await commentOnElement(page);
  // The element ends 4px short of the corner, and its margin reaches past it.
  const element = await elementOnScreen(page, "first");
  await panBy(
    page,
    panel.right - 4 - (element.x + element.width),
    panel.bottom - 4 - (element.y + element.height),
  );

  await send(page);

  await expectSent(page);
  const [{ rect }] = (await sent(page)).captures;
  // How far the picture's corner is from the centre of the panel's.
  const across = rect.x + rect.width - (panel.right - panel.radius);
  const down = rect.y + rect.height - (panel.bottom - panel.radius);
  expect(across).toBeGreaterThan(0);
  expect(down).toBeGreaterThan(0);

  // What a desktop window photographs of it: the whole pixels inside it.
  const inside = {
    x: Math.ceil(rect.x),
    y: Math.ceil(rect.y),
    width: Math.floor(rect.x + rect.width) - Math.ceil(rect.x),
    height: Math.floor(rect.y + rect.height) - Math.ceil(rect.y),
  };
  const corner = {
    x: panel.right - 1,
    y: panel.bottom - 1,
    width: 1,
    height: 1,
  };
  const photograph = (clip: Box) =>
    page.screenshot({ clip, animations: "disabled" });
  // Off the boards, so no outline follows the pointer between two pictures.
  await page.mouse.move(40, 400);
  const picture = await photograph(inside);
  const behind = await photograph(corner);
  await page.locator("[data-fixture-right-panel]").evaluate((beside) => {
    beside.style.background = "rgb(0, 255, 0)";
  });
  // The pane beside does show through the panel's corner.
  expect(await photograph(corner)).not.toEqual(behind);
  expect({
    pastTheCorner: Math.hypot(across, down) > panel.radius + 0.01,
    changesWithThePaneBeside: !(await photograph(inside)).equals(picture),
  }).toEqual({ pastTheCorner: false, changesWithThePaneBeside: false });
});

// The bar remembers the card it sent. A board resized under a selection shows
// the same element, revision and words, so only a new card has its new picture.
const narrowBoard = (page: Page) => page.locator('iframe[title="narrow"]');
const selectionBar = (page: Page) =>
  page.locator("[data-canvas-selection-action]");

/** Selects the narrow board's panel, which brings up the bar. */
async function selectPanel(page: Page): Promise<void> {
  // A board's page is drawn a moment before its frame answers a press.
  await expect(async () => {
    const drawn = await boxOf(narrowBoard(page));
    // The middle of the panel: the board is drawn scaled, 260 across.
    const scale = drawn.width / 260;
    await page.mouse.click(drawn.x + 130 * scale, drawn.y + 164 * scale);
    await expect(selectionBar(page)).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 20_000 });
}

async function sendFromBar(
  page: Page,
  bot: "Helper" | "Checker",
): Promise<void> {
  await selectionBar(page)
    .getByRole("button", { name: "Choose who to send to" })
    .click();
  await page.getByRole("menuitem", { name: bot }).click();
}

/** How many cards each bot's message box holds, the first bot's first. */
async function expectCards(
  page: Page,
  counts: readonly [number, number],
): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const probe = (window as ProbeWindow).__sendProbe;
        return ["send-chat", "send-chat-other"].map(
          (chatId) => probe?.cards(chatId).length,
        );
      }),
    )
    .toEqual(counts);
}

/** Drags the board's right edge out to well over half again its width. */
async function widenBoard(page: Page): Promise<void> {
  const narrow = (await boxOf(narrowBoard(page))).width;
  const edge = await boxOf(
    page.locator(".react-flow__resize-control.line.right"),
  );
  const from = { x: edge.x + edge.width / 2, y: edge.y + edge.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + narrow, from.y, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(async () => (await boxOf(narrowBoard(page))).width)
    .toBeGreaterThan(narrow * 1.5);
}

/** How wide each picture taken so far is. */
async function pictureWidths(page: Page): Promise<readonly number[]> {
  return (await sent(page)).captures.map((capture) => capture.rect.width);
}

test("a board widened under the selection is photographed anew for the next bot, and the first keeps its card", async ({
  page,
}) => {
  await open(page, "?narrow");
  await selectPanel(page);
  await sendFromBar(page, "Helper");
  await expectCards(page, [1, 0]);

  await widenBoard(page);
  await expect(selected(page, "narrow")).toHaveCount(1);
  await sendFromBar(page, "Checker");

  await expectCards(page, [1, 1]);
  const [before, after, ...more] = await pictureWidths(page);
  expect(more).toEqual([]);
  expect(after).toBeGreaterThan(before * 1.5);
});

test("a board that Undo has made narrow again is photographed anew for the next bot", async ({
  page,
}) => {
  await open(page, "?narrow");
  await selectPanel(page);
  const narrow = (await boxOf(narrowBoard(page))).width;
  await widenBoard(page);
  await sendFromBar(page, "Helper");
  await expectCards(page, [1, 0]);

  const zoom = page.getByRole("button", { name: /%, zoom$/ });
  await zoom.click();
  await page.getByRole("menuitem", { name: /^Undo/ }).click();
  // The closed menu hands the keyboard back late, which would close the list
  // of bots opened before that.
  await expect(zoom).toBeFocused();
  await expect
    .poll(async () => (await boxOf(narrowBoard(page))).width)
    .toBeCloseTo(narrow, 0);
  await expect(selected(page, "narrow")).toHaveCount(1);
  await sendFromBar(page, "Checker");

  await expectCards(page, [1, 1]);
  const [before, after, ...more] = await pictureWidths(page);
  expect(more).toEqual([]);
  expect(after).toBeLessThan(before / 1.5);
});
