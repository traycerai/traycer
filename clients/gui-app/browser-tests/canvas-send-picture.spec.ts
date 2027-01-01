import { createHash } from "node:crypto";

import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  apart,
  expectPointing,
  IN_VIEW,
  lineSays,
  NOT_FOUND,
  PAGE_CHANGED,
} from "./support/comment-line.ts";
import {
  boxOf,
  fixture,
  pageDrawn,
  waitForRepaint,
  wheelsDelivered,
  type Box,
} from "./support/fixtures.ts";
import {
  serveArtifactFiles,
  type ServedFile,
} from "./support/serve-artifacts.ts";

// Browser regression: Send to, from the comment box on a canvas or an HTML
// page, keeps a photograph of the commented element only where it was picked, as
// its page says while the photograph is taken. Elsewhere, or gone, the card
// still goes, without a picture: a box does not tell what of it is painted. None
// is taken of one out of its pane at the press, or as the list has left. Layout
// decides all of it: where a board is after a pan or its page after a scroll, and
// the pixels photographed.

test.use({ viewport: { width: 1400, height: 900 }, actionTimeout: 10_000 });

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
/** The commented element in a fixture's page. */
const ELEMENT = "section, rect";
/** Who asks a board's page where the commented element is, while a box is open. */
const ASKERS = 1;
/**
 * How many answers of where an element is a framed page owes the app while a box
 * is open and none reaches it.
 */
const ANSWERS_OWED = 2;
/** The colours of the scrolling page's element, and of the block below it. */
const ELEMENT_COLOUR = [0, 170, 119] as const;
const NEIGHBOUR_COLOUR = [136, 85, 34] as const;
/** The fixture's right panel is magenta, which no board is. */
const PANEL_COLOUR = [255, 0, 255] as const;

/** What someone else saves: the element elsewhere on it, or where it was. */
type SavedPage = "moved" | "in-place";

interface ProbeWindow extends Window {
  __sendProbe?: {
    readonly serve: (url: string) => Promise<ServedFile>;
    readonly saveByAnother: (page: SavedPage) => void;
    readonly captures: () => readonly {
      readonly rect: Box;
      readonly base64: string;
    }[];
    readonly capturesOwed: () => number;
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

/** Opens the fixture, and waits for the element in the frame it shows in. */
async function openShowing(
  page: Page,
  query: "" | "?scrolls" | "?scrolls&named" | "?hollow" | "?page",
  frame: string,
): Promise<void> {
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
    page.frameLocator(`iframe[title="${frame}"]`).locator(ELEMENT),
  ).toBeVisible();
}

const open = (page: Page): Promise<void> => openShowing(page, "", "first");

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

/** Turns comments on, presses the element and writes about it. */
async function writeAbout(
  page: Page,
  comments: Locator,
  press: () => Promise<void>,
): Promise<void> {
  await comments.click();
  // A board's page is drawn a moment before its frame answers a press. A press
  // that is only slow must not be repeated: its late answer would reopen the
  // box under the typing.
  await expect(async () => {
    await press();
    await expect(commentBox(page)).toBeVisible({ timeout: 3000 });
  }).toPass();
  const field = commentBox(page).getByRole("textbox");
  await expect(field).toBeFocused();
  await page.keyboard.insertText(COMMENT);
  await expect(field).toHaveText(COMMENT);
}

const canvasComments = (page: Page): Locator =>
  page
    .getByRole("toolbar", { name: "Canvas view" })
    .getByRole("button", { name: /comment/i });

/** Writes about the first board's element. */
const commentOnElement = (page: Page): Promise<void> =>
  writeAbout(page, canvasComments(page), () => pressElement(page, "first"));

/**
 * Where on screen the element in a frame is now, by its own page, and how many
 * pixels of the screen one of the page's is drawn over.
 */
async function elementNow(
  page: Page,
  frame: string,
): Promise<{ readonly element: Box; readonly scale: number }> {
  const drawn = await boxOf(boardFrame(page, frame));
  const { element, width } = await page
    .frameLocator(`iframe[title="${frame}"]`)
    .locator(ELEMENT)
    .evaluate((commented) => {
      const { x, y, width, height } = commented.getBoundingClientRect();
      return { element: { x, y, width, height }, width: innerWidth };
    });
  const scale = drawn.width / width;
  return {
    element: {
      x: drawn.x + element.x * scale,
      y: drawn.y + element.y * scale,
      width: element.width * scale,
      height: element.height * scale,
    },
    scale,
  };
}

/** Presses the element in a frame where it is now. */
async function pressNow(page: Page, frame: string): Promise<void> {
  const { element } = await elementNow(page, frame);
  await page.mouse.click(
    element.x + element.width / 2,
    element.y + element.height / 2,
  );
}

/** Scrolls the page in a frame by the wheel, and waits for the scroll to end. */
async function wheelPage(page: Page, frame: string, by: number): Promise<void> {
  const root = page.frameLocator(`iframe[title="${frame}"]`).locator("html");
  await root.evaluate((html) => {
    // The last scroll's end would answer for this one.
    html.removeAttribute("data-scrolled");
    addEventListener(
      "scrollend",
      () => html.setAttribute("data-scrolled", ""),
      {
        once: true,
      },
    );
  });
  const drawn = await boxOf(boardFrame(page, frame));
  await page.mouse.move(drawn.x + 20, drawn.y + 20);
  await page.mouse.wheel(0, by);
  await expect(root).toHaveAttribute("data-scrolled", "");
}

/** The name a card gives a photograph it holds. */
const pictureHash = (base64: string): string =>
  createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex");

const wholePixels = ({ x, y, width, height }: Box): Box => ({
  x: Math.round(x),
  y: Math.round(y),
  width: Math.round(width),
  height: Math.round(height),
});

/**
 * Waits for the box to rest 8px under its element, where it has to be drawn
 * before it takes a press aimed there.
 */
async function expectBoxUnder(page: Page, element: Box): Promise<void> {
  await expect
    .poll(async () =>
      Math.abs(
        (await boxOf(commentBox(page))).y - (element.y + element.height) - 8,
      ),
    )
    .toBeLessThan(1);
  await waitForRepaint(page);
}

/**
 * One card went, with a photograph of the element where it is now, and all of
 * it in the picture.
 */
async function expectPictureWhereItIs(
  page: Page,
  element: Box,
  scale: number,
): Promise<void> {
  await expectSent(page);
  const { captures, cards } = await sent(page);
  expect(captures).toHaveLength(1);
  const [{ rect, base64 }] = captures;
  expect(cards.map((card) => card.imageHash)).toEqual([pictureHash(base64)]);
  expect({
    rect: wholePixels(rect),
    ...(await pictureOfElement(page, base64, element)),
  }).toEqual({
    rect: wholePixels({
      x: element.x - 20 * scale,
      y: element.y - 20 * scale,
      width: element.width + 40 * scale,
      height: element.height + 40 * scale,
    }),
    ...ONLY_THE_ELEMENT,
  });
}

/**
 * What a picture holds of the scrolling page: all of the element, as large as
 * it shows on screen but for its few letters, and none of the block below it.
 */
async function pictureOfElement(page: Page, base64: string, element: Box) {
  const ofElement = await countPixels(page, base64, ELEMENT_COLOUR);
  return {
    wholeElement: ofElement > 0.95 * element.width * element.height,
    neighbourPixels: await countPixels(page, base64, NEIGHBOUR_COLOUR),
  };
}

const ONLY_THE_ELEMENT = { wholeElement: true, neighbourPixels: 0 };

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

/**
 * Pans the canvas by wheel events of the app's own page, all at once, at a
 * moment the test runner is too slow to meet: now, or as the Send to list leaves
 * the screen, before anything that waits for that goes on. For the second, call
 * with the list open.
 */
const panAtOnce = (
  page: Page,
  by: { readonly right: number; readonly down: number },
  when: "now" | "as the list leaves",
): Promise<void> =>
  page.evaluate(
    ({ right, down, step, asListLeaves }) => {
      const events = Math.ceil(
        Math.max(Math.abs(right), Math.abs(down)) / step,
      );
      const pan = (): void => {
        for (let event = 0; event < events; event += 1)
          document.querySelector(".react-flow__pane")?.dispatchEvent(
            new WheelEvent("wheel", {
              deltaX: -right / events,
              deltaY: -down / events,
              bubbles: true,
              cancelable: true,
            }),
          );
      };
      if (!asListLeaves) {
        pan();
        return;
      }
      new MutationObserver((_, observer) => {
        if (document.querySelector('[role="menu"]') !== null) return;
        observer.disconnect();
        pan();
      }).observe(document.body, { childList: true, subtree: true });
    },
    { ...by, step: PAN_STEP, asListLeaves: when === "as the list leaves" },
  );

interface HeldWindow extends Window {
  /** The app's questions of a place, while a test holds them back. */
  __held?: unknown[] | null;
  /** What the page does as the Send to list leaves the app's screen. */
  __asMenuLeaves?: () => void;
}

/**
 * Lets a test hold back what the app asks a board's page about an element's
 * place, and tell the page that the Send to list has left. Before `open`: it
 * has to hear before the page's own script does.
 */
async function canHoldQuestions(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const framed: HeldWindow = window;
    window.addEventListener(
      "message",
      (
        event: MessageEvent<{
          readonly method?: unknown;
          readonly fixture?: unknown;
        } | null>,
      ) => {
        if (event.data?.fixture === "menu left") framed.__asMenuLeaves?.();
        else if (
          event.data?.method === "traycer/canvas/element-box" &&
          framed.__held
        ) {
          framed.__held.push(event.data);
          event.stopImmediatePropagation();
        }
      },
      true,
    );
  });
}

const boardPage = (page: Page) =>
  page.frameLocator('iframe[title="first"]').locator("html");

/** From now the first board's page hears no question of a place. */
const holdQuestions = (page: Page): Promise<void> =>
  boardPage(page).evaluate(() => {
    (window as HeldWindow).__held = [];
  });

const questionsHeld = (page: Page): Promise<number> =>
  boardPage(page).evaluate(() => (window as HeldWindow).__held?.length ?? 0);

/**
 * Tells the board's page the moment the Send to list is off the app's screen,
 * before anything that waits for that goes on. Call with the list open.
 */
async function tellWhenMenuLeaves(page: Page): Promise<void> {
  await page.evaluate(() => {
    const frame = document.querySelector<HTMLIFrameElement>(
      'iframe[title="first"]',
    );
    new MutationObserver((_, observer) => {
      if (document.querySelector('[role="menu"]') !== null) return;
      observer.disconnect();
      frame?.contentWindow?.postMessage({ fixture: "menu left" }, "*");
    }).observe(document.body, { childList: true, subtree: true });
  });
}

async function openSendToList(page: Page): Promise<void> {
  await commentBox(page)
    .getByRole("button", { name: "Choose who to send to" })
    .click();
  await expect(page.getByRole("menuitem", { name: /Helper/ })).toBeVisible();
}

const pickHelper = (page: Page): Promise<void> =>
  page.getByRole("menuitem", { name: /Helper/ }).click();

/**
 * Someone else saves the first board, and the new page is drawn, with the old
 * one gone from over it.
 */
async function saveByAnother(page: Page, saved: SavedPage): Promise<void> {
  await page.evaluate(
    (next) => (window as ProbeWindow).__sendProbe?.saveByAnother(next),
    saved,
  );
  const framed = page.frameLocator('iframe[title="first"]');
  await expect(framed.locator("body")).toHaveAttribute("data-revision", "2");
  await pageDrawn(framed);
  // The old page stays on top, out of reach, until the new one has painted.
  await expect(page.locator("iframe[inert]")).toHaveCount(0);
}

/** Runs `before` as the window is asked for a photograph, before it takes it. */
async function asPhotographed(
  page: Page,
  before: () => Promise<unknown>,
): Promise<void> {
  await page.exposeFunction("__beforePhotograph", async () => {
    await before();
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

interface PaintWindow extends Window {
  /** While set, the app does not hear that a board's page has painted. */
  __holdsPaint?: boolean;
  __paintsHeld?: number;
  /** The app's limits on a replaced page that were not let start meanwhile. */
  __limitsHeld?: number;
}

/** `LEAVING_LIMIT_MS` in `sandbox-frame.tsx`. */
const REPLACED_PAGE_LIMIT_MS = 1_000;

/**
 * Lets a test keep from the app a page's word that it has painted, and keep the
 * app from going on without it. Before `open`: it has to hear before the app
 * does.
 */
async function canHoldPaint(page: Page): Promise<void> {
  await page.addInitScript((limit) => {
    if (window !== window.top) return;
    const app: PaintWindow = window;
    const startTimer = window.setTimeout.bind(window);
    Object.assign(window, {
      setTimeout: (
        run: TimerHandler,
        ms: number | undefined,
        ...given: unknown[]
      ): number => {
        // The app takes a replaced page off after a while, painted or not.
        if (
          app.__holdsPaint === true &&
          ms === limit &&
          document.querySelector("iframe[inert]") !== null
        ) {
          app.__limitsHeld = (app.__limitsHeld ?? 0) + 1;
          return 0;
        }
        return startTimer(run, ms, ...given);
      },
    });
    window.addEventListener(
      "message",
      (event: MessageEvent<{ readonly method?: unknown } | null>) => {
        if (
          app.__holdsPaint !== true ||
          event.data?.method !== "traycer/canvas/painted"
        )
          return;
        app.__paintsHeld = (app.__paintsHeld ?? 0) + 1;
        event.stopImmediatePropagation();
      },
      true,
    );
  }, REPLACED_PAGE_LIMIT_MS);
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

/** One card went, about this source, and no picture was asked for. */
async function expectSentWithoutPicture(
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
async function expectSentWithPictureDropped(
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

/** How many pixels of a picture have this colour. */
function countPixels(
  page: Page,
  base64: string,
  colour: readonly [number, number, number],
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
      let count = 0;
      for (let at = 0; at < data.length; at += 4)
        if (wanted.every((part, channel) => data[at + channel] === part))
          count += 1;
      return count;
    },
    { png: base64, wanted: colour },
  );
}

test("an element wholly under the side panel is sent without a picture", async ({
  page,
}) => {
  await open(page);
  await commentOnElement(page);
  await panBy(page, UNDER_PANEL, 0);
  const pane = await boxOf(page.locator("[data-fixture-pane]"));
  expect((await elementOnScreen(page, "first")).x).toBeGreaterThan(
    pane.x + pane.width,
  );

  await send(page);

  await expectSentWithoutPicture(page, "boards/first.html");
});

test("an element across the pane's edge is photographed only as far as the pane goes", async ({
  page,
}) => {
  await open(page);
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
    panelPixels: await countPixels(page, base64, PANEL_COLOUR),
  }).toEqual({ insidePane: true, panelPixels: 0 });
});

test("an element panned out of view, a lookalike in its place, is sent without a picture", async ({
  page,
}) => {
  await open(page);
  await commentOnElement(page);
  await panBy(page, TO_LOOKALIKE, 0);
  await expect(boardFrame(page, "lookalike")).toBeVisible();

  await send(page);

  await expectSentWithoutPicture(page, "boards/first.html");
});

// Panned to where the first board was, the second shows an element that looks
// the same, and the box comes to rest right under it.
test("says its element is out of view, and points away from the lookalike it rests under", async ({
  page,
}) => {
  await open(page);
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
  await open(page);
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

  await expectSentWithoutPicture(page, "boards/first.html");
  expect(asked).toBe(1);
});

test("on a raised canvas, the picture ends inside the panel's round corner", async ({
  page,
}) => {
  await open(page);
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

/** Brings the tab behind to the front, as the app does: the page keeps its box. */
const switchTab = (page: Page): Promise<void> =>
  page.evaluate(() => {
    for (const tab of document.querySelectorAll("[data-fixture-tab]"))
      for (const name of [
        "visible",
        "invisible",
        "pointer-events-auto",
        "pointer-events-none",
      ])
        tab.classList.toggle(name);
  });

interface AnswerWindow extends Window {
  /** Where framed pages have said elements are, while a test holds it. */
  __answers?: MessageEvent<unknown>[] | null;
}

/** `ANSWER_TIMEOUT_MS` in `commented-element-now.ts`. */
const ANSWER_LIMIT_MS = 500;

/**
 * Lets a test hold back what framed pages answer of where an element is, and keep
 * the app from giving up on it meanwhile. Before `open`: it has to hear before
 * the app does.
 */
async function canHoldAnswers(page: Page): Promise<void> {
  await page.addInitScript((limit) => {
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
      (event: MessageEvent<{ readonly result?: { box?: unknown } } | null>) => {
        if (!app.__answers || event.data?.result?.box === undefined) return;
        app.__answers.push(event);
        event.stopImmediatePropagation();
      },
      true,
    );
  }, ANSWER_LIMIT_MS);
}

const holdAnswers = (page: Page): Promise<void> =>
  page.evaluate(() => {
    (window as AnswerWindow).__answers = [];
  });

const answersHeld = (page: Page): Promise<number> =>
  page.evaluate(() => (window as AnswerWindow).__answers?.length ?? 0);

/** The app hears what was held from it, and is held from no more. */
const hearAnswers = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const app: AnswerWindow = window;
    const held = app.__answers ?? [];
    app.__answers = null;
    for (const { data, origin, source } of held)
      dispatchEvent(new MessageEvent("message", { data, origin, source }));
  });

/** Sends, and waits for the send's own question to be held from the app. */
async function sendWithAnswerHeld(page: Page): Promise<void> {
  await holdAnswers(page);
  await expect.poll(() => answersHeld(page)).toBe(ANSWERS_OWED);
  await send(page);
  // The box asks anew as the send begins, and the send asks after it.
  await expect.poll(() => answersHeld(page)).toBe(ANSWERS_OWED + 2);
}

/**
 * Sends, and pans the canvas while the app has not heard from the page, with any
 * photograph that was asked for already taken.
 */
async function sendAndPanBeforeHearing(
  page: Page,
  by: { readonly right: number; readonly down: number },
): Promise<void> {
  await sendWithAnswerHeld(page);
  await expect
    .poll(() =>
      page.evaluate(() => (window as ProbeWindow).__sendProbe?.capturesOwed()),
    )
    .toBe(0);
  await panAtOnce(page, by, "now");
  await waitForRepaint(page);
  await hearAnswers(page);
}

/** Writes about the HTML page's element. */
async function commentOnPageElement(page: Page): Promise<void> {
  // The page's frame is named for its artifact.
  await openShowing(page, "?page", "Sign-ins");
  await writeAbout(page, page.getByRole("button", { name: "Comments" }), () =>
    pressNow(page, "Sign-ins"),
  );
}

/** Writes about the scrolling board's element. */
async function commentOnScrollingBoard(page: Page): Promise<void> {
  await openShowing(page, "?scrolls", "first");
  await writeAbout(page, canvasComments(page), () => pressNow(page, "first"));
}

/**
 * Scrolls a frame's page up by the wheel, far enough that its element is
 * elsewhere and still wholly in view, and waits for the box to follow.
 */
async function scrollByWheel(page: Page, frame: string): Promise<void> {
  const before = await elementNow(page, frame);
  await wheelPage(page, frame, 220 * before.scale);
  const { element, scale } = await elementNow(page, frame);
  expect(element.y).toBeLessThan(before.element.y - 100 * scale);
  expect(element.y).toBeGreaterThan(
    (await boxOf(boardFrame(page, frame))).y + 20 * scale,
  );
  await expectBoxUnder(page, element);
}

/** The scrolling page, as a canvas board and as an HTML artifact. */
const SCROLLING_SURFACES = [
  {
    whose: "a board's",
    frame: "first",
    source: "boards/first.html",
    writeAboutScrollable: async (page: Page): Promise<void> => {
      await commentOnScrollingBoard(page);
      // A board's page takes the wheel while the board is in play, and the box
      // stays open through that.
      await page.getByRole("button", { name: "Play first on canvas" }).click();
      await expect(
        page.getByRole("button", { name: "Stop first (Escape)" }),
      ).toBeVisible();
    },
  },
  {
    whose: "an HTML page's",
    frame: "Sign-ins",
    source: "index.html",
    writeAboutScrollable: commentOnPageElement,
  },
];

for (const surface of SCROLLING_SURFACES) {
  const { whose, frame, source, writeAboutScrollable } = surface;

  test(`${whose} element that has not moved is photographed whole`, async ({
    page,
  }) => {
    await writeAboutScrollable(page);
    const { element, scale } = await elementNow(page, frame);

    await send(page);

    await expectPictureWhereItIs(page, element, scale);
  });

  test(`${whose} element that its page scrolled by the wheel is sent without a picture`, async ({
    page,
  }) => {
    await writeAboutScrollable(page);
    await scrollByWheel(page, frame);

    await send(page);

    await expectSentWithPictureDropped(page, source);
  });
}

test("an element that its page scrolled and scrolled back is photographed", async ({
  page,
}) => {
  await commentOnPageElement(page);
  const before = await elementNow(page, "Sign-ins");
  await scrollByWheel(page, "Sign-ins");
  // Past the top, where the page stops.
  await wheelPage(page, "Sign-ins", -2000);
  const { element, scale } = await elementNow(page, "Sign-ins");
  expect(element).toEqual(before.element);
  await expectBoxUnder(page, element);

  await send(page);

  await expectPictureWhereItIs(page, element, scale);
});

test("an element in its place on a panned canvas is photographed where it is on screen now", async ({
  page,
}) => {
  await commentOnScrollingBoard(page);
  const before = await elementNow(page, "first");
  await panBy(page, 80, 40);
  const { element, scale } = await elementNow(page, "first");
  expect(element.x - before.element.x).toBeCloseTo(80, 0);
  await expectBoxUnder(page, element);

  await send(page);

  await expectPictureWhereItIs(page, element, scale);
});

test("an element in its place on a zoomed canvas is photographed at its size on screen now", async ({
  page,
}) => {
  await commentOnScrollingBoard(page);
  const before = await elementNow(page, "first");
  // A pinch, which arrives as a wheel with Control held, over the canvas above
  // the boards.
  await page.mouse.move(600, 100);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, 20);
  await page.keyboard.up("Control");
  await expect
    .poll(async () => (await elementNow(page, "first")).scale)
    .toBeLessThan(before.scale * 0.95);
  const { element, scale } = await elementNow(page, "first");
  await expectBoxUnder(page, element);

  await send(page);

  await expectPictureWhereItIs(page, element, scale);
});

test("an element that moves as the Send to list leaves, its box not knowing of it, is sent without a picture", async ({
  page,
}) => {
  await canHoldQuestions(page);
  await commentOnScrollingBoard(page);
  // The comment box hears no more of the page, so it cannot know of the move.
  await holdQuestions(page);
  await expect.poll(() => questionsHeld(page)).toBeGreaterThanOrEqual(ASKERS);
  await boardPage(page).evaluate(() => {
    const framed: HeldWindow = window;
    framed.__asMenuLeaves = () => {
      framed.__held = null;
      scrollTo(0, 220);
    };
  });
  await openSendToList(page);
  await tellWhenMenuLeaves(page);

  await pickHelper(page);

  await expectSentWithPictureDropped(page, "boards/first.html");
});

test("an element that the board's page removed is sent without a picture", async ({
  page,
}) => {
  await commentOnScrollingBoard(page);
  await page
    .frameLocator('iframe[title="first"]')
    .locator("section")
    .evaluate((section) => section.remove());
  await expect.poll(() => lineSays(commentBox(page))).toEqual(NOT_FOUND);

  await send(page);

  await expectSentWithPictureDropped(page, "boards/first.html");
});

test("after someone saves the board while the Send to list is up, an element that the new page has elsewhere is sent without a picture", async ({
  page,
}) => {
  await openShowing(page, "?scrolls&named", "first");
  await writeAbout(page, canvasComments(page), () => pressNow(page, "first"));
  await openSendToList(page);
  await saveByAnother(page, "moved");
  // The box takes the list with it as it follows the element.
  await expectBoxUnder(page, (await elementNow(page, "first")).element);

  await pickHelper(page);

  await expectSentWithPictureDropped(page, "boards/first.html");
});

test("after someone saves the board while the Send to list is up, an element with no id is sent without a picture", async ({
  page,
}) => {
  await commentOnScrollingBoard(page);
  await openSendToList(page);
  await saveByAnother(page, "moved");
  await expect.poll(() => lineSays(commentBox(page))).toEqual(PAGE_CHANGED);

  await pickHelper(page);

  await expectSentWithPictureDropped(page, "boards/first.html");
});

test("a page saved by another while the photograph is out leaves the card without a picture", async ({
  page,
}) => {
  await openShowing(page, "?scrolls&named", "first");
  await writeAbout(page, canvasComments(page), () => pressNow(page, "first"));
  // The new page is on screen before the window photographs.
  await asPhotographed(page, () => saveByAnother(page, "in-place"));

  await send(page);

  await expectSentWithPictureDropped(page, "boards/first.html");
});

test("a new page that the old one still covers gives the card no picture", async ({
  page,
}) => {
  await canHoldPaint(page);
  await openShowing(page, "?scrolls&named", "first");
  await writeAbout(page, canvasComments(page), () => pressNow(page, "first"));
  // The app does not hear that the new page painted, so the old one stays on it.
  await page.evaluate(() => {
    (window as PaintWindow).__holdsPaint = true;
    (window as ProbeWindow).__sendProbe?.saveByAnother("in-place");
  });
  await expect(
    page.frameLocator('iframe[title="first"]').locator("body"),
  ).toHaveAttribute("data-revision", "2");
  await expect
    .poll(() => page.evaluate(() => (window as PaintWindow).__paintsHeld ?? 0))
    .toBeGreaterThan(0);
  await expect(page.locator("iframe[inert]")).toHaveCount(1);
  // The app's limit on the old page is held too: it stays however long it is.
  await expect
    .poll(() => page.evaluate(() => (window as PaintWindow).__limitsHeld ?? 0))
    .toBe(1);

  await send(page);

  await expectSentWithPictureDropped(page, "boards/first.html");
});

test("an HTML tab that goes behind before the app hears where the element is gives the card no picture", async ({
  page,
}) => {
  await canHoldAnswers(page);
  await commentOnPageElement(page);

  await sendWithAnswerHeld(page);
  await switchTab(page);
  await hearAnswers(page);

  await expectSentWithPictureDropped(page, "index.html");
});

test("an HTML tab that goes behind while the photograph is out leaves the card without a picture", async ({
  page,
}) => {
  await commentOnPageElement(page);
  await asPhotographed(page, () => switchTab(page));

  await send(page);

  await expectSentWithPictureDropped(page, "index.html");
});

/** Writes about the hollow shape, pressing on its outline. */
async function commentOnHollowShape(page: Page): Promise<void> {
  await openShowing(page, "?hollow", "first");
  // Nothing inside its outline answers a press.
  await writeAbout(page, canvasComments(page), async () => {
    const { element, scale } = await elementNow(page, "first");
    await page.mouse.click(element.x, element.y + 100 * scale);
  });
}

test("a hollow shape of which the pane shows only the inside is sent without a picture", async ({
  page,
}) => {
  await commentOnHollowShape(page);
  const picked = await boxOf(commentBox(page));
  // The board's page now shows nothing but the inside of the shape.
  await boardPage(page).evaluate(() => scrollTo(200, 500));
  // The box follows its element, and a press aimed at it before it has misses.
  await expect
    .poll(async () => (await boxOf(commentBox(page))).y)
    .toBeLessThan(picked.y - 1);
  await waitForRepaint(page);

  await send(page);

  await expectSentWithPictureDropped(page, "boards/first.html");
});

test("an element made transparent in its place is photographed as it was picked", async ({
  page,
}) => {
  await commentOnScrollingBoard(page);
  const { element, scale } = await elementNow(page, "first");
  await page
    .frameLocator('iframe[title="first"]')
    .locator("section")
    .evaluate((section) => {
      section.style.opacity = "0";
    });
  await waitForRepaint(page);

  await send(page);

  await expectSent(page);
  const { captures, cards } = await sent(page);
  expect(captures).toHaveLength(1);
  const [{ rect, base64 }] = captures;
  expect(cards.map((card) => card.imageHash)).toEqual([pictureHash(base64)]);
  expect(wholePixels(rect)).toEqual(
    wholePixels({
      x: element.x - 20 * scale,
      y: element.y - 20 * scale,
      width: element.width + 40 * scale,
      height: element.height + 40 * scale,
    }),
  );
});

/**
 * Pans the canvas until the element is wholly past the pane's right edge, and
 * waits for the box to have followed. Answers with how far that was.
 */
async function panOutOfPane(page: Page): Promise<number> {
  const pane = await boxOf(page.locator("[data-fixture-pane]"));
  const { element } = await elementNow(page, "first");
  const away = pane.x + pane.width - element.x + 10;
  await panBy(page, away, 0);
  await expect
    .poll(async () => (await lineSays(commentBox(page))).notice)
    .toBe("Out of view");
  return away;
}

test("an element out of its pane at the press is sent without a picture, though it is back by the time the list has left", async ({
  page,
}) => {
  await commentOnScrollingBoard(page);
  const before = (await elementNow(page, "first")).element;
  const away = await panOutOfPane(page);
  await openSendToList(page);
  await panAtOnce(page, { right: -away, down: 0 }, "as the list leaves");

  await pickHelper(page);

  await expectSentWithoutPicture(page, "boards/first.html");
  expect((await elementNow(page, "first")).element.x).toBeCloseTo(before.x, 0);
});

test("a hollow shape out of its pane at the press, its inside panned back as the list leaves, is sent without a picture", async ({
  page,
}) => {
  await commentOnHollowShape(page);
  const pane = await boxOf(page.locator("[data-fixture-pane]"));
  const { element, scale } = await elementNow(page, "first");
  const away = await panOutOfPane(page);
  await openSendToList(page);
  // The pane's corner comes to 40px of the page inside the shape's corner,
  // where the board shows none of its outline.
  const inside = 40 * scale;
  await panAtOnce(
    page,
    {
      right: pane.x - inside - (element.x + away),
      down: pane.y - inside - element.y,
    },
    "as the list leaves",
  );

  await pickHelper(page);

  await expectSentWithoutPicture(page, "boards/first.html");
  const after = (await elementNow(page, "first")).element;
  expect(after.x).toBeCloseTo(pane.x - inside, 0);
  expect(after.y).toBeCloseTo(pane.y - inside, 0);
});

// The photograph is taken as `main` takes it, not once the page has answered.
test("an element in its place on a canvas that pans before the app hears from its page is sent with the photograph from before the pan", async ({
  page,
}) => {
  await canHoldAnswers(page);
  await commentOnScrollingBoard(page);
  const { element, scale } = await elementNow(page, "first");

  await sendAndPanBeforeHearing(page, { right: 80, down: 40 });

  await expectPictureWhereItIs(page, element, scale);
  expect((await elementNow(page, "first")).element.x).toBeCloseTo(
    element.x + 80,
    0,
  );
});

test("a hollow shape whose outline a pan takes out of the pane before the app hears from its page is sent with the outline in its picture", async ({
  page,
}) => {
  await canHoldAnswers(page);
  await commentOnHollowShape(page);
  const unzoomed = (await elementNow(page, "first")).scale;
  // A pinch over the canvas, after which the board is wider than the pane.
  await page.mouse.move(600, 100);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -240);
  await page.keyboard.up("Control");
  await expect
    .poll(async () => (await elementNow(page, "first")).scale)
    .toBeGreaterThan(unzoomed * 2);
  const pane = await boxOf(page.locator("[data-fixture-pane]"));
  const { element, scale } = await elementNow(page, "first");
  // The outline reaches 10px of its page past the shape's edge: 4px of the
  // screen's are left inside the pane, and none of its top side. The board covers
  // the pane's width, so the picture's rectangle is the same after the next pan.
  const inPane = {
    x: pane.x - 10 * scale + 4,
    y: pane.y - 34 * scale,
  };
  await panAtOnce(
    page,
    { right: inPane.x - element.x, down: inPane.y - element.y },
    "now",
  );
  await expect
    .poll(async () => (await elementNow(page, "first")).element.x)
    .toBeCloseTo(inPane.x, 0);
  await waitForRepaint(page);

  await sendAndPanBeforeHearing(page, { right: -8, down: 0 });

  await expectSent(page);
  const { captures, cards } = await sent(page);
  expect(captures).toHaveLength(1);
  const [{ rect, base64 }] = captures;
  expect(cards.map((card) => card.imageHash)).toEqual([pictureHash(base64)]);
  expect({ x: Math.round(rect.x), width: Math.round(rect.width) }).toEqual({
    x: pane.x,
    width: pane.width,
  });
  // 4px wide, and hundreds tall.
  expect(await countPixels(page, base64, ELEMENT_COLOUR)).toBeGreaterThan(1000);
});
