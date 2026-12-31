import { expect, test, type Page } from "@playwright/test";

import { lineSays, NOT_FOUND, PAGE_CHANGED } from "./support/comment-line.ts";
import {
  asPhotographed,
  boardFrame,
  canvasComments,
  answersHeld,
  canHoldAnswers,
  cardImage,
  hearAnswers,
  holdAnswers,
  commentBox,
  countDrawings,
  drawingsAsked,
  expectSent,
  expectSentWithPictureDropped,
  panBy,
  PAN_STEP,
  pictureHash,
  pixelsOf,
  send,
  sendFixture,
  sent,
  serveSendFixture,
  writeAbout,
  type ProbeWindow,
} from "./support/canvas-send.ts";
import {
  boxOf,
  pageDrawn,
  waitForRepaint,
  type Box,
} from "./support/fixtures.ts";

// Browser regression: Send to, from the comment box on a canvas or an HTML
// page, keeps a photograph of the commented element only where it was picked, as
// its page says while the photograph is taken. Elsewhere, the photograph is
// dropped and the page draws the element as it has it now; one that cannot be
// drawn, is gone or cannot be told from another goes without a picture. One out
// of its pane at the press is drawn from then on. Layout decides all of it:
// where a board is after a pan or its page after a scroll, and the pixels drawn
// or photographed.
//
// The canvas opens at a fixed zoom, 60%, with its first board in view, and takes
// up to 80px of a wheel event whole, so a pan moves it an exact distance. On a
// screen of two pixels for one, a board at that zoom has more than one of the
// screen's pixels for each of its page's, so an element in full view is
// photographed. A screen that shows it too small is `canvas-send-drawing`'s.

test.use({
  viewport: { width: 1400, height: 900 },
  deviceScaleFactor: 2,
  actionTimeout: 10_000,
});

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
const ELEMENT_COLOUR = "#00aa77";
const NEIGHBOUR_COLOUR = "#885522";
/** The ring in the element of a scrolling page that someone saved later. */
const SAVED_COLOUR = "#5500aa";
/** The drawing of that element with 20px of page around it, at two to one. */
const DRAWN_SIZE = [(583 + 2 * 20) * 2, (200 + 2 * 20) * 2];

/** What someone else saves: the element elsewhere on it, or where it was. */
type SavedPage = "moved" | "in-place";

/** Opens the fixture, and waits for the element in the frame it shows in. */
async function openShowing(
  page: Page,
  query:
    | ""
    | "?scrolls&marked=frame-over-scrolled"
    | "?scrolls"
    | "?scrolls&named"
    | "?scrolls&undrawable"
    | "?hollow"
    | "?hollow&undrawable"
    | "?page"
    | "?page&undrawable",
  frame: string,
): Promise<void> {
  await serveSendFixture(page, (served) => served);
  await page.goto(sendFixture(query));
  await expect(
    page.frameLocator(`iframe[title="${frame}"]`).locator(ELEMENT),
  ).toBeVisible();
}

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

/** Turns the wheel over the canvas with Control held, as a pinch arrives. */
async function pinch(page: Page, down: number): Promise<void> {
  // The app's page is handed a wheel's distance divided by the screen's pixels
  // for each of its own.
  const ratio = await page.evaluate(() => window.devicePixelRatio);
  await page.mouse.move(600, 100);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, down * ratio);
  await page.keyboard.up("Control");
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
  const ofElement = await pixelsOf(page, base64, ELEMENT_COLOUR);
  const ratio = await page.evaluate(() => window.devicePixelRatio);
  return {
    wholeElement:
      ofElement > 0.95 * element.width * element.height * ratio ** 2,
    neighbourPixels: await pixelsOf(page, base64, NEIGHBOUR_COLOUR),
  };
}

const ONLY_THE_ELEMENT = { wholeElement: true, neighbourPixels: 0 };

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
  /** The app's questions of the page, while a test holds them back. */
  __held?: { readonly method?: unknown }[] | null;
  /** What the page does as the Send to list leaves the app's screen. */
  __asMenuLeaves?: () => void;
}

/**
 * Lets a test hold back what the app asks a board's page about an element, where
 * it is and its drawing, and tell the page that the Send to list has left. Before
 * `open`: it has to hear before the page's own script does.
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
          (event.data?.method === "traycer/canvas/element-box" ||
            event.data?.method === "traycer/canvas/draw-element") &&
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

/** From now the first board's page hears no question of an element. */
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

/**
 * One card went, about this source, with its page's drawing of the scrolling
 * page's element as the page has it now: all of it, none of the block below,
 * and the ring only where someone had saved the page. `photographs` were taken
 * before it, and dropped: on an HTML page one can look just like the drawing.
 */
async function expectDrawnAsItIsNow(
  page: Page,
  source: string,
  expected: { readonly photographs: number; readonly ofSavedPage: boolean },
): Promise<void> {
  await expectSent(page);
  const { captures, cards } = await sent(page);
  const { size, base64 } = await cardImage(page);
  const ofElement = await pixelsOf(page, base64, ELEMENT_COLOUR);
  expect({
    photographs: captures.length,
    boards: cards.map((card) => card.board),
    isAPhotograph: captures.some(
      (capture) => pictureHash(capture.base64) === cards[0]?.imageHash,
    ),
    size,
    wholeElement: ofElement > 0.95 * 583 * 200 * 4,
    neighbourPixels: await pixelsOf(page, base64, NEIGHBOUR_COLOUR),
    ofSavedPage: (await pixelsOf(page, base64, SAVED_COLOUR)) > 0,
  }).toEqual({
    ...expected,
    boards: [source],
    isAPhotograph: false,
    size: DRAWN_SIZE,
    wholeElement: true,
    neighbourPixels: 0,
  });
}

/** The photograph that was taken was dropped, and the saved page was drawn. */
const OF_THE_SAVED_PAGE = { photographs: 1, ofSavedPage: true };
/** The photograph that was taken was dropped, and the page was drawn. */
const INSTEAD_OF_A_PHOTOGRAPH = { photographs: 1, ofSavedPage: false };
/** Drawn from the press on: the window was not asked. */
const WITH_NO_PHOTOGRAPH = { photographs: 0, ofSavedPage: false };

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

/** Whether the page's element can be drawn. */
type Also = "" | "&undrawable";

/** Writes about the HTML page's element. */
async function commentOnPageElement(page: Page, also: Also): Promise<void> {
  // The page's frame is named for its artifact.
  await openShowing(page, `?page${also}`, "Sign-ins");
  await writeAbout(page, page.getByRole("button", { name: "Comments" }), () =>
    pressNow(page, "Sign-ins"),
  );
}

/** Writes about the scrolling board's element. */
async function commentOnScrollingBoard(page: Page, also: Also): Promise<void> {
  await openShowing(page, `?scrolls${also}`, "first");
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
    writeAboutScrollable: async (page: Page, also: Also): Promise<void> => {
      await commentOnScrollingBoard(page, also);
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
    await writeAboutScrollable(page, "");
    const { element, scale } = await elementNow(page, frame);

    await send(page);

    await expectPictureWhereItIs(page, element, scale);
  });

  test(`${whose} element that its page scrolled by the wheel is sent with its drawing where it is now`, async ({
    page,
  }) => {
    await writeAboutScrollable(page, "");
    await scrollByWheel(page, frame);

    await send(page);

    await expectDrawnAsItIsNow(page, source, INSTEAD_OF_A_PHOTOGRAPH);
  });

  test(`${whose} element that cannot be drawn, scrolled by the wheel, is sent without a picture`, async ({
    page,
  }) => {
    await writeAboutScrollable(page, "&undrawable");
    await scrollByWheel(page, frame);

    await send(page);

    await expectSentWithPictureDropped(page, source);
  });
}

test("an element that its page scrolled and scrolled back is photographed", async ({
  page,
}) => {
  await commentOnPageElement(page, "");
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
  await commentOnScrollingBoard(page, "");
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
  await commentOnScrollingBoard(page, "");
  const before = await elementNow(page, "first");
  await pinch(page, 20);
  await expect
    .poll(async () => (await elementNow(page, "first")).scale)
    .toBeLessThan(before.scale * 0.95);
  const { element, scale } = await elementNow(page, "first");
  await expectBoxUnder(page, element);

  await send(page);

  await expectPictureWhereItIs(page, element, scale);
});

/**
 * Sends about the scrolling board's element from the Send to list, with its page
 * scrolled by 220px as the list leaves and the comment box not knowing of it.
 */
async function sendAndScrollAsListLeaves(
  page: Page,
  query: "?scrolls" | "?scrolls&marked=frame-over-scrolled",
): Promise<void> {
  await countDrawings(page);
  await canHoldQuestions(page);
  await openShowing(page, query, "first");
  await writeAbout(page, canvasComments(page), () => pressNow(page, "first"));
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
}

test("an element that moves as the Send to list leaves, its box not knowing of it, is drawn where it is then", async ({
  page,
}) => {
  await sendAndScrollAsListLeaves(page, "?scrolls");

  await expectDrawnAsItIsNow(
    page,
    "boards/first.html",
    INSTEAD_OF_A_PHOTOGRAPH,
  );
  expect(await drawingsAsked(page)).toBe(1);
});

test("an element that moves under a frame as the Send to list leaves gets no picture", async ({
  page,
}) => {
  await sendAndScrollAsListLeaves(page, "?scrolls&marked=frame-over-scrolled");

  // Where its drawing says it is now, the drawing would lack the frame.
  await expectSentWithPictureDropped(page, "boards/first.html");
  expect(await drawingsAsked(page)).toBe(1);
});

/** How many drawings the board's page was asked for and has not heard of. */
const drawingsHeld = (page: Page): Promise<number> =>
  boardPage(page).evaluate(
    () =>
      (window as HeldWindow).__held?.filter(
        ({ method }) => method === "traycer/canvas/draw-element",
      ).length ?? 0,
  );

/** `PING_TIMEOUT_MS` in `bridge-host.ts`: the bridge's own wait for an answer. */
const BRIDGE_LIMIT_MS = 5_000;

interface BridgeLimitWindow extends Window {
  __holdsBridgeLimit?: boolean;
}

/**
 * Lets a test keep the bridge from giving up on a question, so that only a send's
 * own limits can end its waits. Before `open`: the app's timers start with it.
 */
async function canHoldBridgeLimit(page: Page): Promise<void> {
  await page.addInitScript((limit) => {
    if (window !== window.top) return;
    const app: BridgeLimitWindow = window;
    const startTimer = window.setTimeout.bind(window);
    Object.assign(window, {
      setTimeout: (
        run: TimerHandler,
        ms: number | undefined,
        ...given: unknown[]
      ): number =>
        app.__holdsBridgeLimit === true && ms === limit
          ? 0
          : startTimer(run, ms, ...given),
    });
  }, BRIDGE_LIMIT_MS);
}

// The app gives up on each question by itself: on where the element is, and on
// its drawing. Which it asks first goes by what of the element the pane shows.
for (const shownOf of ["all", "half"] as const)
  test(`an element of which the pane shows ${shownOf}, its page answering nothing more, is sent without a picture`, async ({
    page,
  }) => {
    await canHoldBridgeLimit(page);
    await canHoldQuestions(page);
    await commentOnScrollingBoard(page, "");
    if (shownOf === "half") {
      const pane = await boxOf(page.locator("[data-fixture-pane]"));
      const { element } = await elementNow(page, "first");
      await panBy(
        page,
        pane.x + pane.width - (element.x + element.width / 2),
        0,
      );
      await expectBoxUnder(page, (await elementNow(page, "first")).element);
    }
    await holdQuestions(page);
    await page.evaluate(() => {
      (window as BridgeLimitWindow).__holdsBridgeLimit = true;
    });

    await send(page);

    await expectSentWithPictureDropped(page, "boards/first.html");
    expect(await drawingsHeld(page)).toBe(1);
  });

test("an element that the board's page removed is sent without a picture", async ({
  page,
}) => {
  await commentOnScrollingBoard(page, "");
  await page
    .frameLocator('iframe[title="first"]')
    .locator("section")
    .evaluate((section) => section.remove());
  await expect.poll(() => lineSays(commentBox(page))).toEqual(NOT_FOUND);

  await send(page);

  await expectSentWithPictureDropped(page, "boards/first.html");
});

test("after someone saves the board while the Send to list is up, an element that the new page has elsewhere is drawn from the new page", async ({
  page,
}) => {
  await openShowing(page, "?scrolls&named", "first");
  await writeAbout(page, canvasComments(page), () => pressNow(page, "first"));
  await openSendToList(page);
  await saveByAnother(page, "moved");
  // The box takes the list with it as it follows the element.
  await expectBoxUnder(page, (await elementNow(page, "first")).element);

  await pickHelper(page);

  await expectDrawnAsItIsNow(page, "boards/first.html", OF_THE_SAVED_PAGE);
});

test("after someone saves the board while the Send to list is up, an element with no id is sent without a picture", async ({
  page,
}) => {
  await commentOnScrollingBoard(page, "");
  await openSendToList(page);
  await saveByAnother(page, "moved");
  await expect.poll(() => lineSays(commentBox(page))).toEqual(PAGE_CHANGED);

  await pickHelper(page);

  await expectSentWithPictureDropped(page, "boards/first.html");
});

test("a page saved by another while the photograph is out is drawn from the new page", async ({
  page,
}) => {
  await openShowing(page, "?scrolls&named", "first");
  await writeAbout(page, canvasComments(page), () => pressNow(page, "first"));
  // The new page is on screen before the window photographs.
  await asPhotographed(page, () => saveByAnother(page, "in-place"));

  await send(page);

  await expectDrawnAsItIsNow(page, "boards/first.html", OF_THE_SAVED_PAGE);
});

test("a new page that the old one still covers is drawn, and the old one is not photographed", async ({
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

  await expectDrawnAsItIsNow(page, "boards/first.html", OF_THE_SAVED_PAGE);
});

test("an HTML tab that goes behind before the app hears where the element is has its element drawn", async ({
  page,
}) => {
  await canHoldAnswers(page, "box");
  await commentOnPageElement(page, "");

  await sendWithAnswerHeld(page);
  await switchTab(page);
  await hearAnswers(page);

  await expectDrawnAsItIsNow(page, "index.html", INSTEAD_OF_A_PHOTOGRAPH);
});

test("an HTML tab that goes behind while the photograph is out has its element drawn", async ({
  page,
}) => {
  await commentOnPageElement(page, "");
  await asPhotographed(page, () => switchTab(page));

  await send(page);

  await expectDrawnAsItIsNow(page, "index.html", INSTEAD_OF_A_PHOTOGRAPH);
});

/** Writes about the hollow shape, pressing on its outline. */
async function commentOnHollowShape(page: Page, also: Also): Promise<void> {
  await openShowing(page, `?hollow${also}`, "first");
  // Nothing inside its outline answers a press.
  await writeAbout(page, canvasComments(page), async () => {
    const { element, scale } = await elementNow(page, "first");
    await page.mouse.click(element.x, element.y + 100 * scale);
  });
}

test("a hollow shape of which the pane shows only the inside is sent without a picture", async ({
  page,
}) => {
  await commentOnHollowShape(page, "");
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
  await commentOnScrollingBoard(page, "");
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

test("an element out of its pane at the press is drawn, though it is back by the time the list has left", async ({
  page,
}) => {
  await commentOnScrollingBoard(page, "");
  const before = (await elementNow(page, "first")).element;
  const away = await panOutOfPane(page);
  await openSendToList(page);
  await panAtOnce(page, { right: -away, down: 0 }, "as the list leaves");

  await pickHelper(page);

  await expectDrawnAsItIsNow(page, "boards/first.html", WITH_NO_PHOTOGRAPH);
  expect((await elementNow(page, "first")).element.x).toBeCloseTo(before.x, 0);
});

test("a hollow shape out of its pane at the press, its inside panned back as the list leaves, is drawn with its outline", async ({
  page,
}) => {
  await commentOnHollowShape(page, "");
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

  await expectSent(page);
  expect((await sent(page)).captures).toEqual([]);
  const { base64 } = await cardImage(page);
  // Its top and left sides, as far as the board's page shows them.
  expect(await pixelsOf(page, base64, ELEMENT_COLOUR)).toBeGreaterThan(100_000);
  const after = (await elementNow(page, "first")).element;
  expect(after.x).toBeCloseTo(pane.x - inside, 0);
  expect(after.y).toBeCloseTo(pane.y - inside, 0);
});

// The photograph is taken as `main` takes it, not once the page has answered.
test("an element in its place on a canvas that pans before the app hears from its page is sent with the photograph from before the pan", async ({
  page,
}) => {
  await canHoldAnswers(page, "box");
  await commentOnScrollingBoard(page, "");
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
  await canHoldAnswers(page, "box");
  // The pane cuts it, so its page is asked to draw it, and here cannot.
  await commentOnHollowShape(page, "&undrawable");
  const unzoomed = (await elementNow(page, "first")).scale;
  // After this one the board is wider than the pane.
  await pinch(page, -240);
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
  expect(await pixelsOf(page, base64, ELEMENT_COLOUR)).toBeGreaterThan(1000);
});
