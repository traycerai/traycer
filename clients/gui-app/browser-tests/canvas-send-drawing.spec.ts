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
  waitForFiniteAnimations,
  waitForRepaint,
  wheelsDelivered,
  type Box,
} from "./support/fixtures.ts";
import { photo } from "./support/photo.ts";
import {
  serveArtifactFiles,
  type ServedFile,
} from "./support/serve-artifacts.ts";

// Browser regression: Send to, from the comment box on a canvas, gives the card
// a picture of the selected element. Where the window shows it well, it is
// photographed; else its page draws it, wherever the board is. One that can be
// neither is photographed as far as it shows in the canvas's pane, never what
// lies beside it; when none of it shows, the card goes without a picture. Layout
// decides all of it: where a board is after a pan, how many of the screen's
// pixels a page's has, and the pixels drawn or photographed.
//
// At 60% a page's pixel has less than one of a screen of one pixel for each of
// its own, so there an element is drawn, and on a screen of two photographed.
//
// The canvas opens at a fixed zoom, 60%, with its first board in view, and takes
// up to 80px of a wheel event whole, so a pan moves it an exact distance.

test.use({ viewport: { width: 1400, height: 900 }, actionTimeout: 10_000 });

/** Ways a page stops drawing an element that keeps its place. */
const HIDING = ["display: none", "visibility: hidden", "opacity: 0"];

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
    readonly serve: (url: string) => Promise<ServedFile>;
    readonly raiseToast: () => void;
    readonly saveByAnother: (page: "lower") => void;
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

/** What the fixture is opened with. */
type Query =
  | ""
  | "?undrawable"
  | "?stacked"
  | "?circled"
  | "?alike"
  | "?alike&heavy"
  | "?heavy"
  | "?paged"
  | "?paged&undrawable"
  | "?paged=over"
  | "?tagged"
  | `?backed=${string}`
  | "?photos"
  | "?chart"
  | "?whole"
  | "?huge";

/** What the first board's element also holds, by that query. */
const ALSO_HELD: Partial<Record<Query, string>> = {
  // Two photos, each light enough for a drawing and together too heavy.
  "?photos": `<img src="one.png" alt=""><img src="other.png" alt="">`,
  // A chart. `toBlob` answers in a page's next idle moment, which can be long
  // after the drawing's limit: here it never does.
  "?chart": `<canvas id="chart" width="1200" height="600" style="position:absolute;right:16px;top:16px;width:100px;height:50px"></canvas><script>HTMLCanvasElement.prototype.toBlob=()=>{};chart.getContext("2d").fillRect(0,0,600,600)</script>`,
  // Random pixels, far too many to be read while the app waits. Here reading
  // them never ends, which would leave the page unable to say where it is.
  // The element is the whole board, which the fixture gives round corners then.
  "?whole": `<style>section{left:0;top:0;width:100%;height:100%}</style>`,
  "?huge": `<canvas id="huge" width="3840" height="2160" style="position:absolute;right:16px;top:16px;width:96px;height:54px"></canvas><script>{const context=huge.getContext("2d"),noise=context.createImageData(3840,2160);for(let at=0;at<noise.data.length;at++)noise.data[at]=at%4===3?255:Math.random()*256;context.putImageData(noise,0,0)}const read=HTMLCanvasElement.prototype.toDataURL;HTMLCanvasElement.prototype.toDataURL=function(...given){while(this===huge);return read.apply(this,given)}</script>`,
};

async function open(page: Page, query: Query): Promise<void> {
  // The window capture the fixture's bridge asks for: the real pixels.
  await page.exposeFunction("__photograph", async (rect: Box) =>
    (await page.screenshot({ clip: rect })).toString("base64"),
  );
  await serveArtifactFiles(page, async (url) => {
    const served = await page.evaluate(
      (requested) => (window as ProbeWindow).__sendProbe?.serve(requested),
      url,
    );
    const held = ALSO_HELD[query];
    if (
      served === undefined ||
      held === undefined ||
      !new URL(url).pathname.endsWith("/first.html")
    )
      return served;
    const html = Buffer.from(served.base64, "base64")
      .toString()
      .replace(/<section[^>]*>/, (tag) => tag + held);
    return { ...served, base64: Buffer.from(html).toString("base64") };
  });
  // The photos in a board are no files of the fixture's. Asked before the above.
  await page.route(
    ({ hostname, pathname }) =>
      hostname.endsWith(".traycer-artifact.invalid") &&
      pathname.endsWith(".png"),
    (route) =>
      route.fulfill({
        contentType: "image/png",
        headers: { "Access-Control-Allow-Origin": "*" },
        body: photo(1_200_000),
      }),
  );
  await page.goto(`${fixture("canvas-send-picture")}${query}`);
  await expect(
    page.frameLocator('iframe[title="first"]').locator("section"),
  ).toBeVisible();
}

/** A board's element, in its page's pixels. */
const PROFILES: Box = { x: 238, y: 256, width: 583, height: 200 };
/** With `?stacked`, the first board's elements under another board and a note. */
const UNDER_BOARD: Box = { x: 600, y: 600, width: 300, height: 100 };
const UNDER_NOTE: Box = { x: 238, y: 600, width: 300, height: 100 };
/** With `?alike`, the two cards: blue at the left, brown at the right. */
const LEFT_CARD: Box = { x: 238, y: 600, width: 280, height: 200 };
const RIGHT_CARD: Box = { x: 538, y: 600, width: 280, height: 200 };
const LEFT_COLOUR = "#225588";
const RIGHT_COLOUR = "#885522";

/** A part of a board's page on screen: the board is drawn scaled. */
async function onScreen(page: Page, board: string, part: Box): Promise<Box> {
  const drawn = await boxOf(boardFrame(page, board));
  const scale = drawn.width / 960;
  return {
    x: drawn.x + part.x * scale,
    y: drawn.y + part.y * scale,
    width: part.width * scale,
    height: part.height * scale,
  };
}

const elementOnScreen = (page: Page, board: string): Promise<Box> =>
  onScreen(page, board, PROFILES);

async function press(page: Page, board: string, part: Box): Promise<void> {
  const element = await onScreen(page, board, part);
  await page.mouse.click(
    element.x + element.width / 2,
    element.y + element.height / 2,
  );
}

const commentOnElement = (page: Page): Promise<void> =>
  commentOn(page, PROFILES);

/** Turns Comment on, presses an element of the first board and writes about it. */
async function commentOn(page: Page, part: Box): Promise<void> {
  await page
    .getByRole("toolbar", { name: "Canvas view" })
    .getByRole("button", { name: /comment/i })
    .click();
  // A board's page is drawn a moment before its frame answers a press. A press
  // that is only slow must not be repeated: its late answer would reopen the
  // box under the typing.
  await expect(async () => {
    await press(page, "first", part);
    await expect(commentBox(page)).toBeVisible({ timeout: 3000 });
  }).toPass();
  await writeComment(page);
}

/** Writes about what the comment box, just opened, is on. */
async function writeComment(page: Page): Promise<void> {
  const field = commentBox(page).getByRole("textbox");
  await expect(field).toBeFocused();
  await page.keyboard.insertText(COMMENT);
  await expect(field).toHaveText(COMMENT);
}

/**
 * Picks an element with the Select tool, which keeps to the one pressed: a
 * comment on what a script made goes to an element of the page's own around it.
 */
async function pick(page: Page, part: Box): Promise<void> {
  await expect(async () => {
    await press(page, "first", part);
    await expect(selected(page, "first")).toBeVisible({ timeout: 3000 });
  }).toPass();
}

const sendPicked = (page: Page): Promise<void> =>
  page.getByRole("button", { name: /^Send to/ }).click();

/** The first board's page, to be read or changed as its own script could. */
const firstPage = (page: Page) =>
  page.frameLocator('iframe[title="first"]').locator("body");

interface AskedWindow extends Window {
  /** Run once, as the page is next asked for a drawing. */
  __whenAsked?: () => void;
  __beforeUnload?: boolean;
}

/**
 * Lets a test step in at the moment a board's page is asked for its drawing,
 * after all that the selection does to follow the page. Before `open`: it has to
 * hear first.
 */
async function stepInAtDrawing(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.addEventListener(
      "message",
      (event: MessageEvent<{ readonly method?: unknown } | null>) => {
        if (event.data?.method !== "traycer/canvas/draw-element") return;
        const asked: AskedWindow = window;
        asked.__whenAsked?.();
        delete asked.__whenAsked;
      },
    );
  });
}

/** Runs `change` as the window is asked for a photograph, before it takes it. */
async function asPhotographed(
  page: Page,
  change: () => Promise<unknown>,
): Promise<void> {
  await page.exposeFunction("__beforePhotograph", async () => {
    await change();
  });
  await page.evaluate(() => {
    const desktop = window as Window & {
      readonly runnerHost?: {
        readonly platform: {
          readonly window: {
            captureRegion: (rect: Box) => Promise<ArrayBuffer>;
          };
        };
      };
      __beforePhotograph?: () => Promise<void>;
    };
    if (desktop.runnerHost === undefined) throw new Error("no bridge");
    const bridge = desktop.runnerHost.platform.window;
    const photograph = bridge.captureRegion;
    bridge.captureRegion = async (rect) => {
      await desktop.__beforePhotograph?.();
      return photograph(rect);
    };
  });
}

/** Where on screen the photograph of an element of the first board is taken. */
const photographOf = (page: Page, part: Box): Promise<Box> =>
  onScreen(page, "first", {
    x: part.x - 20,
    y: part.y - 20,
    width: part.width + 40,
    height: part.height + 40,
  });

/** The one photograph sent was of this place on screen, as near as a pixel. */
async function expectPhotographedAt(page: Page, place: Box): Promise<void> {
  await expectSentPhotographed(page);
  const [{ rect }] = (await sent(page)).captures;
  for (const side of ["x", "y", "width", "height"] as const)
    expect(Math.abs(rect[side] - place[side]), side).toBeLessThan(1);
}

/** Plays a board and stops it, after which the app keeps its page loaded. */
async function playAndStop(page: Page, board: string): Promise<void> {
  const play = page.getByRole("button", { name: `Play ${board} on canvas` });
  await play.click();
  await page.getByRole("button", { name: `Stop ${board} (Escape)` }).click();
  await expect(play).toBeVisible();
}

/** Turns the canvas to another of its pages. */
async function turnTo(page: Page, name: "Page" | "Second"): Promise<void> {
  const pages = page.getByRole("button", { name: "Pages" });
  await pages.click();
  await page
    .getByRole("list", { name: "Canvas pages" })
    .getByRole("button", { name, exact: true })
    .click();
  await expect(pages).toHaveText(name);
}

/** Has the app unload the first board's page, and load it again unchanged. */
async function unloadAndLoadAgain(page: Page): Promise<void> {
  await firstPage(page).evaluate(() => {
    (window as AskedWindow).__beforeUnload = true;
  });
  await panBy(page, TO_LOOKALIKE, 0);
  await expect(boardFrame(page, "first")).toHaveCount(0);
  await panBy(page, -TO_LOOKALIKE, 0);
  await expect(
    page.frameLocator('iframe[title="first"]').locator("section"),
  ).toBeVisible();
  expect(
    await firstPage(page).evaluate(
      () => (window as AskedWindow).__beforeUnload ?? false,
    ),
  ).toBe(false);
}

/** Someone else saves the first board, and its new version is shown. */
async function saveByAnother(page: Page): Promise<void> {
  await page.evaluate(() =>
    (window as ProbeWindow).__sendProbe?.saveByAnother("lower"),
  );
  await expect(async () => {
    await expect(
      page.frameLocator('iframe[title="first"]').locator("section"),
    ).toHaveCSS("background-color", "rgb(170, 119, 0)", { timeout: 1000 });
  }).toPass();
}

/** Has the desktop's window give no photograph, or refuse to take one. */
async function failPhotographs(
  page: Page,
  how: "gives none" | "refuses",
): Promise<void> {
  await page.evaluate((rejects) => {
    const desktop = window as Window & {
      readonly runnerHost?: {
        readonly platform: {
          readonly window: { captureRegion: () => Promise<null> };
        };
      };
    };
    if (desktop.runnerHost === undefined) throw new Error("no bridge");
    desktop.runnerHost.platform.window.captureRegion = () =>
      rejects ? Promise.reject(new Error("no capture")) : Promise.resolve(null);
  }, how === "refuses");
}

/** The box says why, keeps what was typed, and nothing reached the bot. */
async function expectNotSent(page: Page, why: string): Promise<void> {
  await expect(commentBox(page).getByRole("alert")).toHaveText(why);
  await expect(commentBox(page).getByRole("textbox")).toHaveText(COMMENT);
  expect(await sent(page)).toEqual({ captures: [], cards: [] });
}

const NOT_CAPTURED = "The selected region could not be captured. Try again.";

/**
 * Makes each `?alike` card shallow enough that a selector tells the two apart,
 * by their place among their siblings alone.
 */
async function flattenCards(page: Page): Promise<void> {
  await page
    .frameLocator('iframe[title="first"]')
    .locator("[data-card]")
    .evaluateAll((cards) => {
      for (const card of cards)
        card.replaceChildren(
          ...Array.from(card.querySelectorAll("div:not(:has(*))")),
        );
    });
}

/** Moves the canvas's content right and down by these many pixels. */
async function panBy(page: Page, right: number, down: number): Promise<void> {
  const content = () =>
    page.locator(".react-flow__viewport").evaluate((element) => {
      const moved = new DOMMatrix(getComputedStyle(element).transform);
      return { x: moved.e, y: moved.f };
    });
  const before = await content();
  // A page is handed a wheel's distance divided by the screen's pixels for each
  // of its own.
  const ratio = await page.evaluate(() => window.devicePixelRatio);
  const events = Math.ceil(
    Math.max(Math.abs(right), Math.abs(down)) / PAN_STEP,
  );
  // Over the canvas, above the boards.
  await page.mouse.move(600, 100);
  await wheelsDelivered(
    page,
    Array.from({ length: events }, () => ({
      deltaX: (-right * ratio) / events,
      deltaY: (-down * ratio) / events,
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

interface CountingWindow extends Window {
  __drawingsAsked?: number;
}

/** Counts, in each framed page, the drawings it is asked for. */
async function countDrawings(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.addEventListener(
      "message",
      (event: MessageEvent<{ readonly method?: unknown } | null>) => {
        if (event.data?.method !== "traycer/canvas/draw-element") return;
        const counting: CountingWindow = window;
        counting.__drawingsAsked = (counting.__drawingsAsked ?? 0) + 1;
      },
    );
  });
}

async function drawingsAsked(page: Page): Promise<number> {
  const counts = await Promise.all(
    page
      .frames()
      .map((frame) =>
        frame.evaluate(() => (window as CountingWindow).__drawingsAsked ?? 0),
      ),
  );
  return counts.reduce((total, count) => total + count, 0);
}

/** Pans the element under a toolbar of the canvas, still inside the pane. */
async function panUnderToolbar(page: Page): Promise<void> {
  const bar = await boxOf(page.getByRole("toolbar", { name: "Canvas view" }));
  const from = await elementOnScreen(page, "first");
  await panBy(
    page,
    bar.x + bar.width / 2 - (from.x + from.width),
    bar.y + bar.height / 2 - from.y,
  );
  const pane = await boxOf(page.locator("[data-fixture-pane]"));
  const element = await elementOnScreen(page, "first");
  expect(element.x).toBeGreaterThan(pane.x);
  expect(element.y).toBeGreaterThan(pane.y);
  expect(element.x + element.width).toBeLessThan(pane.x + pane.width);
  expect(element.y).toBeLessThan(bar.y + bar.height);
  expect(element.x + element.width).toBeGreaterThan(bar.x);
}

/** Raises a toast, and pans the element partly under it, still in the pane. */
async function panUnderToast(page: Page): Promise<void> {
  await page.evaluate(() => (window as ProbeWindow).__sendProbe?.raiseToast());
  const toast = page.locator("[data-sonner-toast]");
  await expect(toast).toHaveAttribute("data-mounted", "true");
  await waitForFiniteAnimations(page);
  const over = await boxOf(toast);
  const from = await elementOnScreen(page, "first");
  // Its top right part goes under the toast, short of the toolbar beside.
  await panBy(
    page,
    over.x + over.width / 2 - (from.x + from.width),
    over.y + over.height / 2 - from.y,
  );
  const pane = await boxOf(page.locator("[data-fixture-pane]"));
  const bar = await boxOf(page.getByRole("toolbar", { name: "Canvas view" }));
  const element = await elementOnScreen(page, "first");
  expect(element.x).toBeGreaterThan(pane.x);
  expect(element.y).toBeGreaterThan(pane.y);
  expect(element.y).toBeLessThan(over.y + over.height);
  expect(element.x + element.width).toBeGreaterThan(over.x);
  expect(element.x + element.width).toBeLessThan(bar.x);
}

/** Zooms out until a screen of two pixels has less than one for a page's one. */
async function zoomFarOut(page: Page): Promise<void> {
  const zoom = page
    .getByRole("toolbar", { name: "Canvas view" })
    .getByRole("button", { name: /, zoom$/ });
  await zoom.click();
  await page.getByRole("menuitem", { name: "25%", exact: true }).click();
  await expect(zoom).toHaveText("25%");
}

/** The size of the card's picture, and a digest of its pixels. */
function cardPixels(page: Page): Promise<string> {
  return page
    .getByTestId("browser-annotation-card")
    .locator("img")
    .evaluate(async (image: HTMLImageElement) => {
      await image.decode();
      const { naturalWidth: width, naturalHeight: height } = image;
      const context = new OffscreenCanvas(width, height).getContext("2d");
      if (context === null) throw new Error("no 2d context");
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, width, height);
      const digest = await crypto.subtle.digest("SHA-256", data);
      const hex = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
      return `${String(width)}x${String(height)} ${hex}`;
    });
}

/** The colour of one pixel of a picture, as `#rrggbb`. */
function pixelColour(
  page: Page,
  base64: string,
  at: { readonly x: number; readonly y: number },
): Promise<string> {
  return page.evaluate(
    async ({ png, x, y }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const context = new OffscreenCanvas(image.width, image.height).getContext(
        "2d",
      );
      if (context === null) throw new Error("no 2d context");
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(x, y, 1, 1);
      return `#${Array.from(data.slice(0, 3))
        .map((part) => part.toString(16).padStart(2, "0"))
        .join("")}`;
    },
    { png: base64, ...at },
  );
}

/** How many pixels of a picture have a colour, given as `#rrggbb`. */
function pixelsOf(page: Page, base64: string, colour: string): Promise<number> {
  return page.evaluate(
    async ({ png, wanted }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const context = new OffscreenCanvas(image.width, image.height).getContext(
        "2d",
      );
      if (context === null) throw new Error("no 2d context");
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, image.height);
      const [red, green, blue] = [1, 3, 5].map((at) =>
        Number.parseInt(wanted.slice(at, at + 2), 16),
      );
      let count = 0;
      for (let at = 0; at < data.length; at += 4)
        if (data[at] === red && data[at + 1] === green && data[at + 2] === blue)
          count += 1;
      return count;
    },
    { png: base64, wanted: colour },
  );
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
    // The fixture's right panel is magenta, which no board is.
    panelPixels: await pixelsOf(page, base64, "#ff00ff"),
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

  await press(page, "lookalike", PROFILES);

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

test.describe("on a screen of two pixels for one", () => {
  test.use({ deviceScaleFactor: 2 });

  test("an element in full view is photographed, and its page is not asked to draw it", async ({
    page,
  }) => {
    await countDrawings(page);
    await open(page, "");
    await commentOnElement(page);

    await send(page);

    await expectSentPhotographed(page);
    expect(await drawingsAsked(page)).toBe(0);
  });

  const HIDDEN_IN_PART: Readonly<
    Record<string, (page: Page) => Promise<void>>
  > = {
    "panned out of view": (page) => panBy(page, TO_LOOKALIKE, 0),
    "wholly under the side panel": (page) => panBy(page, UNDER_PANEL, 0),
    "partly under the side panel": async (page) => {
      await panBy(page, ACROSS_EDGE, 0);
      const pane = await boxOf(page.locator("[data-fixture-pane]"));
      const element = await elementOnScreen(page, "first");
      expect(element.x).toBeLessThan(pane.x + pane.width);
      expect(element.x + element.width).toBeGreaterThan(pane.x + pane.width);
    },
    "with 7px of it past the pane's edge": async (page) => {
      const pane = await boxOf(page.locator("[data-fixture-pane]"));
      const from = await elementOnScreen(page, "first");
      await panBy(page, pane.x + pane.width + 7 - (from.x + from.width), 0);
      const element = await elementOnScreen(page, "first");
      const past = element.x + element.width - (pane.x + pane.width);
      expect(past).toBeGreaterThan(6);
      expect(past).toBeLessThan(8);
    },
    "under the canvas's toolbar": panUnderToolbar,
    "under a toast": panUnderToast,
    "zoomed out to less than a pixel for each of its page's": zoomFarOut,
  };

  for (const [where, hide] of Object.entries(HIDDEN_IN_PART))
    test(`an element ${where} is drawn, and the window is not photographed`, async ({
      page,
    }) => {
      await open(page, "");
      await commentOnElement(page);
      await hide(page);

      await send(page);

      await expectSentDrawn(page);
    });

  test("an element whole in the pane is photographed, though its board runs past it", async ({
    page,
  }) => {
    await open(page, "");
    await commentOnElement(page);
    const pane = await boxOf(page.locator("[data-fixture-pane]"));
    const from = await elementOnScreen(page, "first");
    await panBy(page, pane.x + pane.width - 20 - (from.x + from.width), 0);
    const board = await boxOf(boardFrame(page, "first"));
    expect(board.x + board.width).toBeGreaterThan(pane.x + pane.width + 8);

    await send(page);

    await expectSentPhotographed(page);
  });

  test("an element that reaches its board's round corners is drawn", async ({
    page,
  }) => {
    await open(page, "?whole");
    await commentOnElement(page);

    await send(page);

    await expectSent(page);
    expect(await cardPicture(page)).toMatchObject({ middle: DRAWN.middle });
    expect((await sent(page)).captures).toEqual([]);
  });

  test("nothing of a board behind gets into the picture through a board's round corners", async ({
    page,
  }) => {
    /** What shows at the first board's corner, and the picture then sent. */
    const sentOver = async (colour: string) => {
      const over = await page.context().newPage();
      await open(over, `?backed=${colour}`);
      const board = await boxOf(boardFrame(over, "first"));
      const corner = await over.screenshot({
        clip: { x: board.x, y: board.y, width: 1, height: 1 },
      });
      await commentOnElement(over);
      await send(over);
      await expectSent(over);
      const picture = await cardPixels(over);
      await over.close();
      return { corner: corner.toString("base64"), picture };
    };

    const red = await sentOver("ff0000");
    const blue = await sentOver("0000ff");

    expect(blue.corner).not.toBe(red.corner);
    expect(blue.picture).toBe(red.picture);
  });

  /** Gives the first board's element a style that hides it. */
  const hide = (page: Page, style: string): Promise<void> =>
    firstPage(page)
      .locator("section")
      .evaluate((element, css) => element.setAttribute("style", css), style);

  for (const style of HIDING) {
    test(`an element given ${style} before Send to is photographed where it was`, async ({
      page,
    }) => {
      await countDrawings(page);
      await open(page, "");
      await commentOnElement(page);
      const picked = await photographOf(page, PROFILES);
      await hide(page, style);

      await send(page);

      await expectPhotographedAt(page, picked);
      expect(await drawingsAsked(page)).toBe(0);
    });

    test(`an element given ${style} before Send to, panned out of view, gets no picture`, async ({
      page,
    }) => {
      await countDrawings(page);
      await open(page, "");
      await commentOnElement(page);
      await hide(page, style);
      await panBy(page, TO_LOOKALIKE, 0);

      await send(page);

      await expectSentWithoutPicture(page);
      expect(await drawingsAsked(page)).toBe(1);
    });
  }

  test("an element that moved away and settled back as the window is photographed is in its picture", async ({
    page,
  }) => {
    await open(page, "");
    await commentOnElement(page);
    const section = firstPage(page).locator("section");
    const picked = await photographOf(page, PROFILES);
    await asPhotographed(page, () =>
      section.evaluate(async (element) => {
        element.style.transform = "";
        await new Promise((painted) =>
          requestAnimationFrame(() => requestAnimationFrame(painted)),
        );
      }),
    );
    const sendButton = commentBox(page).getByRole("button", {
      name: /^Send to/,
    });
    const { y: before } = await boxOf(sendButton);
    // Wholly off the place it was picked at.
    await section.evaluate((element) => {
      element.style.transform = "translateY(300px)";
    });
    // The comment box follows its element a moment later, and a press aimed
    // before it has lands beside the button and sends nothing.
    const { height: moved } = await onScreen(page, "first", {
      ...PROFILES,
      height: 300,
    });
    await expect
      .poll(async () => (await boxOf(sendButton)).y - before)
      .toBeCloseTo(moved, 0);
    // The box stands over the board's frame now, which takes a press aimed there
    // until the window has drawn the box in front of it.
    await waitForRepaint(page);

    await send(page);

    await expectPhotographedAt(page, picked);
    expect(await cardPicture(page)).toMatchObject({ middle: "#00aa77" });
  });

  for (const [how, why] of [
    ["gives none", NOT_CAPTURED],
    ["refuses", "no capture"],
  ] as const)
    test(`an element in full view is not sent when the window ${how}: the box says why and keeps its text`, async ({
      page,
    }) => {
      await countDrawings(page);
      await open(page, "");
      await failPhotographs(page, how);
      await commentOnElement(page);

      await send(page);

      await expectNotSent(page, why);
      expect(await drawingsAsked(page)).toBe(0);
    });

  /** Checks that an item of the canvas lies over part of an element. */
  async function expectLiesOver(
    page: Page,
    node: string,
    part: Box,
  ): Promise<void> {
    const over = await boxOf(
      page.locator(`.react-flow__node[data-id="${node}"]`),
    );
    const element = await onScreen(page, "first", part);
    expect(over.x).toBeLessThan(element.x + element.width);
    expect(over.x + over.width).toBeGreaterThan(element.x);
    expect(over.y).toBeLessThan(element.y + element.height);
    expect(over.y + over.height).toBeGreaterThan(element.y);
  }

  test("an element under the edge of a later board is drawn, and the window is not photographed", async ({
    page,
  }) => {
    await open(page, "?stacked");
    await commentOn(page, UNDER_BOARD);
    await expectLiesOver(page, "board:boards/over.html", UNDER_BOARD);

    await send(page);

    await expectSent(page);
    expect(await cardPicture(page)).toMatchObject({
      size: [
        (UNDER_BOARD.width + 2 * 20) * 2,
        (UNDER_BOARD.height + 2 * 20) * 2,
      ],
      middle: "#884400",
    });
    expect((await sent(page)).captures).toEqual([]);
  });

  test("an element under a sticky note is photographed, the note with it", async ({
    page,
  }) => {
    await open(page, "?stacked");
    await commentOn(page, UNDER_NOTE);
    await expectLiesOver(page, "note:sticky", UNDER_NOTE);
    // A place where the note lies over the element.
    const both = await onScreen(page, "first", {
      x: 269,
      y: 680,
      width: 0,
      height: 0,
    });

    await send(page);

    await expectSentPhotographed(page);
    const [{ rect, base64 }] = (await sent(page)).captures;
    expect(
      await pixelColour(page, base64, {
        x: Math.round((both.x - rect.x) * 2),
        y: Math.round((both.y - rect.y) * 2),
      }),
    ).toBe("#ffee00");
  });

  test("an element with a circle drawn round it is photographed, the circle with it", async ({
    page,
  }) => {
    await open(page, "?circled");
    await commentOnElement(page);

    await send(page);

    await expectSentPhotographed(page);
    const [{ base64 }] = (await sent(page)).captures;
    expect(await pixelsOf(page, base64, "#ff8800")).toBeGreaterThan(0);
  });

  test("an element beside a later board is photographed", async ({ page }) => {
    await open(page, "?stacked");
    await expect(
      page.locator('.react-flow__node[data-id="board:boards/over.html"]'),
    ).toBeInViewport();
    await commentOnElement(page);

    await send(page);

    await expectSentPhotographed(page);
  });

  test("of two alike cards that a script made, the picked one is photographed", async ({
    page,
  }) => {
    await open(page, "?alike");
    await pick(page, LEFT_CARD);

    await sendPicked(page);

    await expectSentPhotographed(page);
    expect(await cardPicture(page)).toMatchObject({ middle: LEFT_COLOUR });
  });

  /** Picks the left of two cards of one text, and swaps their places. */
  async function pickThenSwap(page: Page): Promise<void> {
    const cards = page.frameLocator('iframe[title="first"]');
    await cards.locator("[data-card] div:not(:has(*))").evaluateAll((faces) => {
      for (const face of faces) face.textContent = "Card";
    });
    await pick(page, LEFT_CARD);
    await cards
      .locator("[data-card]")
      .evaluateAll(([one, other]: HTMLElement[]) => {
        [one.style.left, other.style.left] = [other.style.left, one.style.left];
      });
  }

  test("two cards that a script made swap places before Send to: the place of the pick is photographed", async ({
    page,
  }) => {
    await open(page, "?alike");
    await pickThenSwap(page);

    await sendPicked(page);

    await expectSentPhotographed(page);
    expect(await cardPicture(page)).toMatchObject({ middle: RIGHT_COLOUR });
  });

  /** The card went with its page's drawing, of a card of this colour. */
  async function expectCardDrawn(page: Page, colour: string): Promise<void> {
    await expectSent(page);
    expect((await sent(page)).captures).toEqual([]);
    expect(await cardPicture(page)).toMatchObject({ middle: colour });
  }

  test("two cards that a script made swap places before Send to, seen too small to photograph well: the picked one is drawn", async ({
    page,
  }) => {
    await open(page, "?alike");
    await pickThenSwap(page);
    await zoomFarOut(page);

    await sendPicked(page);

    await expectCardDrawn(page, LEFT_COLOUR);
  });

  test("a hidden sibling is put before two cards that a script made: the picked card is drawn", async ({
    page,
  }) => {
    await stepInAtDrawing(page);
    await open(page, "?alike");
    await flattenCards(page);
    await pick(page, RIGHT_CARD);
    await zoomFarOut(page);
    // Put there as the drawing is asked, or the selection would follow first.
    await firstPage(page).evaluate((body) => {
      (window as AskedWindow).__whenAsked = () => {
        const hidden = document.createElement("div");
        hidden.hidden = true;
        body.prepend(hidden);
      };
    });

    await sendPicked(page);

    await expectCardDrawn(page, RIGHT_COLOUR);
  });

  test("a picked card that is taken out of the page is not drawn as the other one", async ({
    page,
  }) => {
    await stepInAtDrawing(page);
    await open(page, "?alike");
    await flattenCards(page);
    await pick(page, LEFT_CARD);
    await zoomFarOut(page);
    await firstPage(page).evaluate(() => {
      (window as AskedWindow).__whenAsked = () =>
        document.querySelector('[data-card="Ana"]')?.remove();
    });

    await sendPicked(page);

    // Its page draws nothing, so the window is photographed: the empty place.
    await expectSentPhotographed(page);
    expect(await cardPicture(page)).toMatchObject({ middle: "#111111" });
    await expect(
      page.frameLocator('iframe[title="first"]').locator('[data-card="Ana"]'),
    ).toHaveCount(0);
  });

  /**
   * A board that was played is kept loaded, and hidden on another page. The
   * comment box stays open there with its Send, which the Select toolbar does
   * not. It is opened from that toolbar, since Comment mode puts the page list
   * away.
   */
  async function commentAndTurnAway(page: Page): Promise<void> {
    await playAndStop(page, "first");
    await pick(page, PROFILES);
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await writeComment(page);
    await turnTo(page, "Second");
    await expect(
      page.locator('.react-flow__node[data-id="board:boards/first.html"]'),
    ).toBeHidden();
  }

  test("an element of a board that is kept on another page is drawn, and the page shown is not photographed", async ({
    page,
  }) => {
    await open(page, "?paged");
    await commentAndTurnAway(page);

    await send(page);

    await expectSentDrawn(page);
  });

  test("an element of a board that is kept on another page, and that cannot be drawn, goes without a picture", async ({
    page,
  }) => {
    await open(page, "?paged&undrawable");
    await commentAndTurnAway(page);

    await send(page);

    await expectSentWithoutPicture(page);
  });

  test("a board kept from another page, later in the order and over the element's place, does not stop the photograph", async ({
    page,
  }) => {
    await open(page, "?paged=over");
    await turnTo(page, "Second");
    await playAndStop(page, "elsewhere");
    await turnTo(page, "Page");
    await expect(
      page.locator('.react-flow__node[data-id="board:boards/elsewhere.html"]'),
    ).toBeHidden();
    await expectLiesOver(page, "board:boards/elsewhere.html", PROFILES);
    await commentOnElement(page);

    await send(page);

    await expectSentPhotographed(page);
    expect(await cardPicture(page)).toMatchObject({ middle: "#00aa77" });
  });
});

test("an element that cannot be drawn, and whose photograph fails, is not sent: the box says why and keeps its text", async ({
  page,
}) => {
  await countDrawings(page);
  await open(page, "?undrawable");
  await failPhotographs(page, "gives none");
  await commentOnElement(page);

  await send(page);

  await expectNotSent(page, NOT_CAPTURED);
  expect(await drawingsAsked(page)).toBe(1);
});

test("an element hidden before Send to, too small on screen to photograph well, gets no drawing: the window is photographed", async ({
  page,
}) => {
  await countDrawings(page);
  await open(page, "");
  await commentOnElement(page);
  const picked = await photographOf(page, PROFILES);
  await firstPage(page)
    .locator("section")
    .evaluate((element) => {
      element.style.display = "none";
    });

  await send(page);

  await expectPhotographedAt(page, picked);
  expect(await drawingsAsked(page)).toBe(1);
});

test("a board saved by someone else: an element with an id is drawn, as it is now", async ({
  page,
}) => {
  await open(page, "?tagged");
  await commentOnElement(page);
  await saveByAnother(page);

  await send(page);

  await expectSent(page);
  expect(await cardPicture(page)).toEqual({
    ...DRAWN,
    inside: "#aa7700",
    middle: "#aa7700",
  });
  expect((await sent(page)).captures).toEqual([]);
});

test("a board saved by someone else: an element with only a place in the old file is photographed where it was picked, and not drawn", async ({
  page,
}) => {
  await countDrawings(page);
  await open(page, "");
  await commentOnElement(page);
  const picked = await photographOf(page, PROFILES);
  await saveByAnother(page);

  await send(page);

  await expectPhotographedAt(page, picked);
  // Asked for, as it does not show well, and refused.
  expect(await drawingsAsked(page)).toBe(1);
});

test("a board unloaded and loaded again unchanged: the element is drawn", async ({
  page,
}) => {
  await open(page, "?heavy");
  await commentOnElement(page);
  await unloadAndLoadAgain(page);

  await send(page);

  await expectSentDrawn(page);
});
