// What the specs of `canvas-send-picture.tsx` share: opening it, writing about
// an element, moving the canvas, sending, and reading what reached the bot.
import { createHash } from "node:crypto";

import { expect, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, wheelsDelivered, type Box } from "./fixtures.ts";
import { serveArtifactFiles, type ServedFile } from "./serve-artifacts.ts";

export const PAN_STEP = 80;
/** Puts the second board where the first opened, and the first out of sight. */
export const TO_LOOKALIKE = -1200;
/** Takes the first board's element wholly under the right panel. */
export const UNDER_PANEL = 640;
/** Takes it across the pane's right edge. */
export const ACROSS_EDGE = 480;
export const COMMENT = "This looks like a profile.";

/** What the fixture tells a spec, and does at its word. */
export interface ProbeWindow extends Window {
  __sendProbe?: {
    readonly serve: (url: string) => Promise<ServedFile>;
    readonly raiseToast: () => void;
    readonly saveByAnother: (page: "moved" | "in-place" | "lower") => void;
    readonly captures: () => readonly {
      readonly rect: Box;
      readonly base64: string;
    }[];
    readonly capturesOwed: () => number;
    readonly gallery: () => {
      readonly marks: readonly { readonly id: string; readonly kind: string }[];
      readonly kinds: readonly string[];
    };
    readonly isCountedIn: (id: string, area: Box) => boolean;
    readonly cards: () => readonly {
      readonly imageHash: string | null;
      readonly board: string | null;
    }[];
  };
}

export const commentBox = (page: Page): Locator =>
  page.getByRole("dialog", { name: "New comment" });

export const boardFrame = (page: Page, board: string): Locator =>
  page.locator(`iframe[title="${board}"]`);

/** The outlines a board shows: under the pointer, and on the selected element. */
export const outlines = (page: Page, board: string): Locator =>
  page
    .locator(`.react-flow__node[data-id="board:boards/${board}.html"]`)
    .locator("[data-canvas-selection-outline]");

export const selected = (page: Page, board: string): Locator =>
  outlines(page, board).and(page.locator(".ring-1"));

/**
 * Sets up what the fixture asks of a run before it is opened: its window's
 * capture, taking real pixels, and its boards' files. `rewrite` changes a
 * board's file on its way to the page.
 */
export async function serveSendFixture(
  page: Page,
  rewrite: (served: ServedFile, url: string) => ServedFile,
): Promise<void> {
  await page.exposeFunction("__photograph", async (rect: Box) =>
    (await page.screenshot({ clip: rect })).toString("base64"),
  );
  await serveArtifactFiles(page, async (url) => {
    const served = await page.evaluate(
      (requested) => (window as ProbeWindow).__sendProbe?.serve(requested),
      url,
    );
    return served === undefined ? served : rewrite(served, url);
  });
}

export const sendFixture = (query: string): string =>
  `${fixture("canvas-send-picture")}${query}`;

/** A board's element, in its page's pixels. */
export const PROFILES: Box = { x: 238, y: 256, width: 583, height: 200 };

/** A part of a board's page on screen: the board is drawn scaled. */
export async function onScreen(
  page: Page,
  board: string,
  part: Box,
): Promise<Box> {
  const drawn = await boxOf(boardFrame(page, board));
  const scale = drawn.width / 960;
  return {
    x: drawn.x + part.x * scale,
    y: drawn.y + part.y * scale,
    width: part.width * scale,
    height: part.height * scale,
  };
}

export const elementOnScreen = (page: Page, board: string): Promise<Box> =>
  onScreen(page, board, PROFILES);

export async function press(
  page: Page,
  board: string,
  part: Box,
): Promise<void> {
  const element = await onScreen(page, board, part);
  await page.mouse.click(
    element.x + element.width / 2,
    element.y + element.height / 2,
  );
}

export const canvasComments = (page: Page): Locator =>
  page
    .getByRole("toolbar", { name: "Canvas view" })
    .getByRole("button", { name: /comment/i });

/** Writes about what the comment box, just opened, is on. */
async function writeComment(page: Page): Promise<void> {
  const field = commentBox(page).getByRole("textbox");
  await expect(field).toBeFocused();
  await page.keyboard.insertText(COMMENT);
  await expect(field).toHaveText(COMMENT);
}

/** Turns comments on, presses the element and writes about it. */
export async function writeAbout(
  page: Page,
  comments: Locator,
  pressElement: () => Promise<void>,
): Promise<void> {
  await comments.click();
  // A board's page is drawn a moment before its frame answers a press. A press
  // that is only slow must not be repeated: its late answer would reopen the
  // box under the typing.
  await expect(async () => {
    await pressElement();
    await expect(commentBox(page)).toBeVisible({ timeout: 3000 });
  }).toPass();
  await writeComment(page);
}

/** Turns Comment on, presses a part of the first board and writes about it. */
export const commentOn = (page: Page, part: Box): Promise<void> =>
  writeAbout(page, canvasComments(page), () => press(page, "first", part));

/**
 * Picks an element with the Select tool, which keeps to the one pressed: a
 * comment on what a script made goes to an element of the page's own around it.
 */
export async function pick(page: Page, part: Box): Promise<void> {
  await expect(async () => {
    await press(page, "first", part);
    await expect(selected(page, "first")).toBeVisible({ timeout: 3000 });
  }).toPass();
}

export const sendPicked = (page: Page): Promise<void> =>
  page.getByRole("button", { name: /^Send to/ }).click();

/** Moves the canvas's content right and down by these many pixels. */
export async function panBy(
  page: Page,
  right: number,
  down: number,
): Promise<void> {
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

/** Runs `change` as the window is asked for a photograph, before it takes it. */
export async function asPhotographed(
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

export async function send(page: Page): Promise<void> {
  await commentBox(page)
    .getByRole("button", { name: /^Send to/ })
    .click();
}

/** What has reached the window's capture and the bot's message box. */
export function sent(page: Page) {
  return page.evaluate(() => {
    const probe = (window as ProbeWindow).__sendProbe;
    if (probe === undefined) throw new Error("the fixture has no probe");
    return { captures: probe.captures(), cards: probe.cards() };
  });
}

/** The box closes, which it does only on a send that worked. */
export async function expectSent(page: Page): Promise<void> {
  await expect(commentBox(page)).toBeHidden();
  await expect(page.getByTestId("browser-annotation-card")).toHaveCount(1);
}

/** One card went, about this source, and no picture was asked for. */
export async function expectSentWithoutPicture(
  page: Page,
  source: string,
): Promise<void> {
  await expectSent(page);
  const { captures, cards } = await sent(page);
  expect({ captured: captures.map((capture) => capture.rect), cards }).toEqual({
    captured: [],
    cards: [{ imageHash: null, board: source }],
  });
}

/** One card went, about this source, without the photograph that was taken. */
export async function expectSentWithPictureDropped(
  page: Page,
  source: string,
): Promise<void> {
  await expectSent(page);
  const { captures, cards } = await sent(page);
  expect({ photographs: captures.length, cards }).toEqual({
    photographs: 1,
    cards: [{ imageHash: null, board: source }],
  });
}

/** The name a card gives a photograph it holds. */
export const pictureHash = (base64: string): string =>
  createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex");

/** The card's picture: its size, and its bytes in base64. */
export function cardImage(page: Page) {
  return page
    .getByTestId("browser-annotation-card")
    .locator("img")
    .evaluate(async (image: HTMLImageElement) => {
      await image.decode();
      const file = await (await fetch(image.src)).blob();
      const url = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === "string") resolve(reader.result);
        };
        reader.readAsDataURL(file);
      });
      return {
        size: [image.naturalWidth, image.naturalHeight],
        base64: url.slice(url.indexOf(",") + 1),
      };
    });
}

/** How many pixels of a picture have a colour, given as `#rrggbb`. */
export function pixelsOf(
  page: Page,
  base64: string,
  colour: string,
): Promise<number> {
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

interface AnswerWindow extends Window {
  /** Where framed pages have said elements are, while a test holds it. */
  __answers?: MessageEvent<unknown>[] | null;
}

/** `ANSWER_TIMEOUT_MS` in `commented-element-now.ts`. */
const ANSWER_LIMIT_MS = 500;

/**
 * Lets a test hold back what framed pages answer, and keep the app from giving
 * up on it meanwhile: of where an element is, its drawing's answer with it
 * (`box`), or of a drawing alone (`picture`). Before the fixture is opened: it
 * has to hear before the app does.
 */
export async function canHoldAnswers(
  page: Page,
  held: "box" | "picture",
): Promise<void> {
  await page.addInitScript(
    ({ limit, key }) => {
      if (window !== window.top) return;
      const app: AnswerWindow = window;
      const startTimer = window.setTimeout.bind(window);
      Object.assign(window, {
        setTimeout: (
          run: TimerHandler,
          ms: number | undefined,
          ...given: unknown[]
        ): number =>
          app.__answers && ms === limit ? 0 : startTimer(run, ms, ...given),
      });
      window.addEventListener(
        "message",
        (
          event: MessageEvent<{
            readonly result?: { box?: unknown; picture?: unknown };
          } | null>,
        ) => {
          if (!app.__answers || event.data?.result?.[key] === undefined) return;
          app.__answers.push(event);
          event.stopImmediatePropagation();
        },
        true,
      );
    },
    { limit: ANSWER_LIMIT_MS, key: held },
  );
}

export const holdAnswers = (page: Page): Promise<void> =>
  page.evaluate(() => {
    (window as AnswerWindow).__answers = [];
  });

export const answersHeld = (page: Page): Promise<number> =>
  page.evaluate(() => (window as AnswerWindow).__answers?.length ?? 0);

/** The app hears what was held from it, and is held from no more. */
export const hearAnswers = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const app: AnswerWindow = window;
    const held = app.__answers ?? [];
    app.__answers = null;
    for (const { data, origin, source } of held)
      dispatchEvent(new MessageEvent("message", { data, origin, source }));
  });

/**
 * The drawing of the first board's element with 20px of page around it, at two
 * picture pixels for each of the page's, whatever the canvas's zoom. Colours
 * are read along the line through its middle, across its left border: one white
 * page pixel, so two sharp ones in the picture.
 */
export const DRAWN = {
  size: [(583 + 2 * 20) * 2, (200 + 2 * 20) * 2],
  around: "#111111",
  edge: ["#ffffff", "#ffffff"],
  inside: "#00aa77",
  middle: "#00aa77",
};

/** The size of the card's picture, and its colours along that middle line. */
export function cardPicture(page: Page) {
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
export async function expectSentDrawn(page: Page): Promise<void> {
  await expectSent(page);
  expect(await cardPicture(page)).toEqual(DRAWN);
  const { captures, cards } = await sent(page);
  expect({ captures, boards: cards.map((card) => card.board) }).toEqual({
    captures: [],
    boards: ["boards/first.html"],
  });
}

/** One card went, with the window's photograph for its picture. */
export async function expectSentPhotographed(page: Page): Promise<void> {
  await expectSent(page);
  const { captures, cards } = await sent(page);
  expect(captures).toHaveLength(1);
  expect(cards.map((card) => card.imageHash)).toEqual([
    pictureHash(captures[0].base64),
  ]);
}

interface CountingWindow extends Window {
  __drawingsAsked?: number;
}

/** Counts, in each framed page, the drawings it is asked for. */
export async function countDrawings(page: Page): Promise<void> {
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

export async function drawingsAsked(page: Page): Promise<number> {
  const counts = await Promise.all(
    page
      .frames()
      .map((frame) =>
        frame.evaluate(() => (window as CountingWindow).__drawingsAsked ?? 0),
      ),
  );
  return counts.reduce((total, count) => total + count, 0);
}

/** Sets the canvas's zoom from its menu. */
export async function zoomTo(
  page: Page,
  percent: "25%" | "50%",
): Promise<void> {
  const zoom = page
    .getByRole("toolbar", { name: "Canvas view" })
    .getByRole("button", { name: /, zoom$/ });
  await zoom.click();
  await page.getByRole("menuitem", { name: percent, exact: true }).click();
  await expect(zoom).toHaveText(percent);
}

/** Plays a board and stops it, after which the app keeps its page loaded. */
export async function playAndStop(page: Page, board: string): Promise<void> {
  const play = page.getByRole("button", { name: `Play ${board} on canvas` });
  await play.click();
  await page.getByRole("button", { name: `Stop ${board} (Escape)` }).click();
  await expect(play).toBeVisible();
}

/** Turns the canvas to another of its pages. */
export async function turnTo(
  page: Page,
  name: "Page" | "Second",
): Promise<void> {
  const pages = page.getByRole("button", { name: "Pages" });
  await pages.click();
  await page
    .getByRole("list", { name: "Canvas pages" })
    .getByRole("button", { name, exact: true })
    .click();
  await expect(pages).toHaveText(name);
}

/**
 * A board that was played is kept loaded, and hidden on another page. The
 * comment box stays open there with its Send, which the Select toolbar does
 * not. It is opened from that toolbar, since Comment mode puts the page list
 * away.
 */
export async function commentAndTurnAway(page: Page): Promise<void> {
  await playAndStop(page, "first");
  await pick(page, PROFILES);
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await writeComment(page);
  await turnTo(page, "Second");
  await expect(
    page.locator('.react-flow__node[data-id="board:boards/first.html"]'),
  ).toBeHidden();
}
