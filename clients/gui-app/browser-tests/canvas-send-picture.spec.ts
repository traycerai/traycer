import { createHash } from "node:crypto";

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
import { photo } from "./support/photo.ts";

// Browser regression: Send to, from the comment box on a canvas, gives the card
// a picture of the selected element. Its page draws it, wherever the board is.
// One that cannot be drawn is photographed instead, and only as far as it shows
// in the canvas's pane, never what lies beside it; when none of it shows, the
// card goes without a picture. Layout decides all of it: where a board is after
// a pan, and the pixels drawn or photographed.
//
// The canvas opens at a fixed zoom, 60%, with its first board in view, and takes
// up to 80px of a wheel event whole, so a pan moves it an exact distance.

test.use({ viewport: { width: 1400, height: 900 }, actionTimeout: 10_000 });

const PAN_STEP = 80;
/** Puts the second board where the first opened, and the first out of sight. */
const TO_LOOKALIKE = -1200;
/** Takes the first board's element wholly under the right panel. */
const UNDER_PANEL = 640;
/** Takes it across the pane's right edge. */
const ACROSS_EDGE = 480;
const COMMENT = "This looks like a profile.";
/**
 * The drawing of the first board's element with 20px of page around it, at two
 * picture pixels for each of the page's, whatever the canvas's zoom. Colours
 * are read along the line through its middle, across its left border: one white
 * page pixel, so two sharp ones in the picture.
 */
const DRAWN = {
  size: [(583 + 2 * 20) * 2, (200 + 2 * 20) * 2],
  around: "#111111",
  edge: ["#ffffff", "#ffffff"],
  inside: "#00aa77",
  middle: "#00aa77",
};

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

/** The outlines a board shows: under the pointer, and on the selected element. */
const outlines = (page: Page, board: string) =>
  page
    .locator(`.react-flow__node[data-id="board:boards/${board}.html"]`)
    .locator("[data-canvas-selection-outline]");

const selected = (page: Page, board: string) =>
  outlines(page, board).and(page.locator(".ring-1"));

/** What the first board's element also holds, by the query it is opened with. */
const ALSO_HELD = {
  // Two photos, each light enough for a drawing and together too heavy.
  "?photos": `<img src="one.png" alt=""><img src="other.png" alt="">`,
  // A chart. `toBlob` answers in a page's next idle moment, which can be long
  // after the drawing's limit: here it never does.
  "?chart": `<canvas id="chart" width="1200" height="600" style="position:absolute;right:16px;top:16px;width:100px;height:50px"></canvas><script>HTMLCanvasElement.prototype.toBlob=()=>{};chart.getContext("2d").fillRect(0,0,600,600)</script>`,
  // Random pixels, far too many to be read while the app waits. Here reading
  // them never ends, which would leave the page unable to say where it is.
  "?huge": `<canvas id="huge" width="3840" height="2160" style="position:absolute;right:16px;top:16px;width:96px;height:54px"></canvas><script>{const context=huge.getContext("2d"),noise=context.createImageData(3840,2160);for(let at=0;at<noise.data.length;at++)noise.data[at]=at%4===3?255:Math.random()*256;context.putImageData(noise,0,0)}const read=HTMLCanvasElement.prototype.toDataURL;HTMLCanvasElement.prototype.toDataURL=function(...given){while(this===huge);return read.apply(this,given)}</script>`,
};

async function open(
  page: Page,
  query: "" | "?undrawable" | keyof typeof ALSO_HELD,
): Promise<void> {
  // The window capture the fixture's bridge asks for: the real pixels.
  await page.exposeFunction("__photograph", async (rect: Box) =>
    (await page.screenshot({ clip: rect })).toString("base64"),
  );
  // Boards come from an address no network answers; the page serves them.
  await page.route(
    /^https:\/\/artifact-[^/]+\.traycer-artifact\.invalid\//,
    async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith(".png")) {
        await route.fulfill({
          contentType: "image/png",
          headers: { "Access-Control-Allow-Origin": "*" },
          body: photo(1_200_000),
        });
        return;
      }
      const served = await page.evaluate(
        (url) => (window as ProbeWindow).__sendProbe?.serve(url),
        route.request().url(),
      );
      if (served === undefined) {
        await route.abort();
        return;
      }
      const file = Buffer.from(served.base64, "base64");
      await route.fulfill({
        status: served.status,
        contentType: served.mediaType,
        body:
          query !== "" &&
          query !== "?undrawable" &&
          pathname.endsWith("/first.html")
            ? file
                .toString()
                .replace(/<section[^>]*>/, (tag) => tag + ALSO_HELD[query])
            : file,
      });
    },
  );
  await page.goto(`${fixture("canvas-send-picture")}${query}`);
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

/** The size of the card's picture, and its colours along that middle line. */
function cardPicture(page: Page) {
  return page
    .getByTestId("browser-annotation-card")
    .locator("img")
    .evaluate(async (image: HTMLImageElement) => {
      await image.decode();
      const context = new OffscreenCanvas(
        image.naturalWidth,
        image.naturalHeight,
      ).getContext("2d");
      if (context === null) throw new Error("no 2d context");
      context.drawImage(image, 0, 0);
      const colourAt = (x: number): string => {
        const { data } = context.getImageData(x, image.naturalHeight / 2, 1, 1);
        return `#${Array.from(data.slice(0, 3))
          .map((part) => part.toString(16).padStart(2, "0"))
          .join("")}`;
      };
      return {
        size: [image.naturalWidth, image.naturalHeight],
        around: colourAt(39),
        edge: [colourAt(40), colourAt(41)],
        inside: colourAt(42),
        middle: colourAt(image.naturalWidth / 2),
      };
    });
}

/**
 * One card about the first board went, with the drawing of its element, and the
 * window was not photographed.
 */
async function expectSentDrawn(page: Page): Promise<void> {
  await expectSent(page);
  expect(await cardPicture(page)).toEqual(DRAWN);
  const { captures, cards } = await sent(page);
  expect({ captures, boards: cards.map((card) => card.board) }).toEqual({
    captures: [],
    boards: ["boards/first.html"],
  });
}

/** One card went, with the window's photograph for its picture. */
async function expectSentPhotographed(page: Page): Promise<void> {
  await expectSent(page);
  const { captures, cards } = await sent(page);
  expect(captures).toHaveLength(1);
  const photograph = Buffer.from(captures[0].base64, "base64");
  expect(cards.map((card) => card.imageHash)).toEqual([
    createHash("sha256").update(photograph).digest("hex"),
  ]);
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

test("an element wholly under the side panel is sent with its picture, whole and sharp", async ({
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

  await expectSentDrawn(page);
});

test("an element that cannot be drawn, across the pane's edge, is photographed only as far as the pane goes", async ({
  page,
}) => {
  await open(page, "?undrawable");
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

test("an element with more in photos than a drawing takes is photographed, in time", async ({
  page,
}) => {
  await open(page, "?photos");
  await expect
    .poll(() =>
      page
        .frameLocator('iframe[title="first"]')
        .locator("section img")
        .evaluateAll((images: HTMLImageElement[]) =>
          images.map((image) => image.naturalWidth),
        ),
    )
    .toEqual([1, 1]);
  await commentOnElement(page);

  await send(page);

  await expectSentPhotographed(page);
});

test("an element with a canvas too large to read is photographed", async ({
  page,
}) => {
  await open(page, "?huge");
  await commentOnElement(page);

  await send(page);

  await expectSentPhotographed(page);
});

test("a chart panned under the side panel is sent with its element's picture", async ({
  page,
}) => {
  await open(page, "?chart");
  await commentOnElement(page);
  await panBy(page, UNDER_PANEL, 0);
  const pane = await boxOf(page.locator("[data-fixture-pane]"));
  expect((await elementOnScreen(page, "first")).x).toBeGreaterThan(
    pane.x + pane.width,
  );

  await send(page);

  await expectSentDrawn(page);
});

test("an element panned out of view, a lookalike in its place, is sent with its own picture", async ({
  page,
}) => {
  await open(page, "");
  await commentOnElement(page);
  await panBy(page, TO_LOOKALIKE, 0);
  await expect(boardFrame(page, "lookalike")).toBeVisible();

  await send(page);

  await expectSentDrawn(page);
});

test("an element that cannot be drawn, wholly under the side panel, is sent without a picture", async ({
  page,
}) => {
  await open(page, "?undrawable");
  await commentOnElement(page);
  await panBy(page, UNDER_PANEL, 0);
  const pane = await boxOf(page.locator("[data-fixture-pane]"));
  expect((await elementOnScreen(page, "first")).x).toBeGreaterThan(
    pane.x + pane.width,
  );

  await send(page);

  await expectSentWithoutPicture(page);
});

// Panned to where the first board was, the second shows its element in the same
// place, and the box comes to rest right under it.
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

test("after a declined press on a lookalike, a kept draft still sends its own element's picture", async ({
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

  await expectSentDrawn(page);
  expect(asked).toBe(1);
});

test("on a raised canvas, the photograph ends inside the panel's round corner", async ({
  page,
}) => {
  await open(page, "?undrawable");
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
