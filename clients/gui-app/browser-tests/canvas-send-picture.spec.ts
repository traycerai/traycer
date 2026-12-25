import { expect, test, type Page } from "@playwright/test";

import {
  boxOf,
  fixture,
  wheelsDelivered,
  type Box,
} from "./support/fixtures.ts";

// Browser regression: Send to, from the comment box on a canvas, photographs
// only what shows of the element in the canvas's pane, never what lies beside
// it. When none of it shows, the card still goes, without a picture. Layout
// decides all of it: where a board is after a pan, and the pixels photographed.
//
// The canvas opens at a fixed zoom with its first board in view, and pans by up
// to 80px for each wheel event, so a number of events is an exact distance.

test.use({ viewport: { width: 1400, height: 900 }, actionTimeout: 10_000 });

const PAN_STEP = 80;
/** Puts the second board where the first opened, and the first out of sight. */
const TO_LOOKALIKE = 15;
/** Takes the first board's element wholly under the right panel. */
const UNDER_PANEL = -8;
/** Takes it across the pane's right edge. */
const ACROSS_EDGE = -6;
const COMMENT = "This looks like a profile.";

interface ProbeWindow extends Window {
  __sendProbe?: {
    readonly serve: (url: string) => Promise<{
      readonly status: number;
      readonly mediaType: string;
      readonly base64: string;
    }>;
    readonly captures: () => readonly {
      readonly rect: Box;
      readonly base64: string;
    }[];
    readonly cards: () => readonly {
      readonly imageHash: string | null;
      readonly board: string | null;
    }[];
  };
}

const commentBox = (page: Page) =>
  page.getByRole("dialog", { name: "New comment" });

const boardFrame = (page: Page, board: string) =>
  page.locator(`iframe[title="${board}"]`);

async function open(page: Page): Promise<void> {
  // The window capture the fixture's bridge asks for: the real pixels.
  await page.exposeFunction("__photograph", async (rect: Box) =>
    (await page.screenshot({ clip: rect })).toString("base64"),
  );
  // Boards come from an address no network answers; the page serves them.
  await page.route(
    /^https:\/\/artifact-[^/]+\.traycer-artifact\.invalid\//,
    async (route) => {
      const served = await page.evaluate(
        (url) => (window as ProbeWindow).__sendProbe?.serve(url),
        route.request().url(),
      );
      if (served === undefined) {
        await route.abort();
        return;
      }
      await route.fulfill({
        status: served.status,
        contentType: served.mediaType,
        body: Buffer.from(served.base64, "base64"),
      });
    },
  );
  await page.goto(fixture("canvas-send-picture"));
  await expect(
    page.frameLocator('iframe[title="first"]').locator("section"),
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

/** Pans the canvas: a positive number of steps moves its content left. */
async function pan(page: Page, steps: number): Promise<void> {
  const contentLeft = (): Promise<number> =>
    page
      .locator(".react-flow__viewport")
      .evaluate(
        (element) => new DOMMatrix(getComputedStyle(element).transform).e,
      );
  const before = await contentLeft();
  // Over the pane, above the boards.
  await page.mouse.move(600, 100);
  await wheelsDelivered(
    page,
    Array.from({ length: Math.abs(steps) }, () => ({
      deltaX: Math.sign(steps) * PAN_STEP,
      deltaY: 0,
    })),
    0,
  );
  await expect.poll(contentLeft).toBeCloseTo(before - steps * PAN_STEP, 0);
}

async function send(page: Page): Promise<void> {
  await commentBox(page)
    .getByRole("button", { name: /^Send to/ })
    .click();
}

/** What has reached the window's capture and the bot's message box. */
function sent(page: Page) {
  return page.evaluate(() => {
    const probe = (window as ProbeWindow).__sendProbe;
    if (probe === undefined) throw new Error("the fixture has no probe");
    return { captures: probe.captures(), cards: probe.cards() };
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
  await open(page);
  await commentOnElement(page);
  await pan(page, UNDER_PANEL);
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
  await open(page);
  await commentOnElement(page);
  await pan(page, ACROSS_EDGE);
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
  await open(page);
  await commentOnElement(page);
  await pan(page, TO_LOOKALIKE);
  await expect(boardFrame(page, "lookalike")).toBeVisible();

  await send(page);

  await expectSentWithoutPicture(page);
});

test("a kept draft sends its own element without a picture, not the one now outlined", async ({
  page,
}) => {
  await open(page);
  await commentOnElement(page);
  await pan(page, TO_LOOKALIKE);
  // "Discard this comment draft?", declined.
  let asked = 0;
  page.on("dialog", (dialog) => {
    asked += 1;
    void dialog.dismiss();
  });
  await expect(async () => {
    await pressElement(page, "lookalike");
    await expect(
      page
        .locator('.react-flow__node[data-id="board:boards/lookalike.html"]')
        .locator("[data-canvas-selection-outline].ring-1"),
    ).toBeVisible({ timeout: 1000 });
  }).toPass();
  await expect.poll(() => asked).toBeGreaterThan(0);
  await expect(commentBox(page).getByRole("textbox")).toHaveText(COMMENT);

  await send(page);

  await expectSentWithoutPicture(page);
});
