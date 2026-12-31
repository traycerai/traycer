import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  board,
  boxOnBoard,
  commentsToggle,
  loadCanvas,
  openCanvas,
  openTwoPanes,
  pickOnBoard,
  pointOnBoard,
  type ProbeWindow,
  serveBoardsFromPage,
  waitForSettle,
  waitForViewportSteady,
  walkBothPagesInFullView,
} from "./support/canvas-play.ts";
import {
  ANOTHER_PAGE,
  NOT_SHOWN,
  expectPointing,
  expectSays,
  GO_BACK,
  IN_VIEW,
  lineSays,
  type LineSays,
  NOT_FOUND,
  PAGE_CHANGED,
  recordBox,
  recordNotices,
  SELECT_AGAIN,
} from "./support/comment-line.ts";
import {
  clipDrawing,
  drawInstead,
  SHAPES_BEYOND_THEIR_DRAWING,
} from "./support/drawn-shapes.ts";
import {
  boxOf,
  fixture,
  nextFrames,
  wheelsDelivered,
  type Box,
  type Point,
  waitForRepaint,
} from "./support/fixtures.ts";
import {
  holdAnswers,
  holdBoardAnswers,
  installAnswerHold,
  releaseAnswers,
  waitForHeldAnswer,
} from "./support/held-page-answers.ts";
import { holdPolls, installPollHold } from "./support/held-polls.ts";
import {
  recordPageReports,
  recordPlaceAnswers,
} from "./support/place-answers.ts";
import { hoverUntilOutlined } from "./support/selection-outline.ts";

// Where the box of a comment being written on a canvas stands: beside what the
// comment is on through pans, zooms and drags, at its pane's edge while that is
// out of view, and inside its pane. Real layout, wheel input and frames, which
// jsdom has none of.

test.use({ viewport: { width: 1400, height: 900 }, actionTimeout: 10_000 });

/** Kept between the box and what it is beside, and the edge it rests at. */
const GAP = 8;
const BOX = '[data-slot="anchored-draft-popover"]';
const WORDS = "words";
const BOARD_A_FRAME = 'iframe[title="A"]';
const NAME = '[data-tid="name"]';
/** A sticky below the boards, clear of both. */
const STICKY = {
  type: "sticky",
  page: "page",
  x: 100,
  y: 520,
  w: 240,
  h: 100,
  text: "Ship it",
} as const;
const STICKY_NODE = '.react-flow__node[data-id="note:sticky"]';
const TOKEN = '[data-tid="token"]';
/** Has board A's page keep its name out until a press in it, or `addName`. */
const NAME_ADDED_LATE = `<script>(() => {
  const name = document.querySelector('[data-tid="name"]');
  if (name.textContent !== "A") return;
  const { parentNode, nextSibling } = name;
  name.remove();
  window.addName = () => parentNode.insertBefore(name, nextSibling);
  addEventListener("click", window.addName);
})();</script>`;
const NAME_BELOW_THE_FOLD = `<style>[data-tid="name"]{position:absolute;top:3000px}</style>`;

interface LateNameWindow extends Window {
  readonly addName?: () => void;
}

function commentBox(page: Page): Locator {
  return page.locator(BOX);
}

function field(page: Page): Locator {
  return page.locator(`${BOX} [contenteditable]`);
}

/** The line above the field: what the comment is on. Pressed, it brings that back. */
function label(page: Page): Locator {
  return page.locator(`${BOX} > button`).first();
}

/** The outline of the element commented on. */
function outline(within: Page | Locator): Locator {
  return within.locator("[data-canvas-selection-outline].ring-1");
}

async function writeWords(page: Page): Promise<void> {
  await expect(field(page)).toBeFocused();
  await page.keyboard.type(WORDS);
  await expect(field(page)).toHaveText(WORDS);
}

async function clickName(page: Page, within: Page | Locator): Promise<void> {
  await pickOnBoard(page, within, "A", NAME);
  await writeWords(page);
}

/** A comment on the name on board A, with words in its box. */
async function commentOnName(page: Page, query: string): Promise<void> {
  await openCanvas(page, query);
  await commentsToggle(page).click();
  await clickName(page, page);
}

/** The lower left corner of the element commented on. */
async function underOutline(within: Page | Locator): Promise<Point> {
  const on = await boxOf(outline(within));
  return { x: on.x, y: on.y + on.height };
}

interface BoardPlace {
  /** Across and down board A's page, both in widths of it. */
  readonly across: number;
  readonly down: number;
}

/**
 * A place on the canvas, kept by where board A's page is, so that it can be
 * found again after any pan or zoom, and in the board's full view.
 */
async function boardPlace(page: Page, at: Point): Promise<BoardPlace> {
  return placeWithin(await boxOf(page.locator(BOARD_A_FRAME)), at);
}

function placeWithin(board: Box, at: Point): BoardPlace {
  return {
    across: (at.x - board.x) / board.width,
    down: (at.y - board.y) / board.width,
  };
}

function placeOn(board: Box, { across, down }: BoardPlace): Point {
  return {
    x: board.x + across * board.width,
    y: board.y + down * board.width,
  };
}

async function placeNow(page: Page, place: BoardPlace): Promise<Point> {
  return placeOn(await boxOf(page.locator(BOARD_A_FRAME)), place);
}

/** How far the box is from standing under `place`, its left edge on it. */
async function offFrom(page: Page, place: BoardPlace): Promise<number> {
  const box = await boxOf(commentBox(page));
  const at = await placeNow(page, place);
  return Math.max(Math.abs(box.x - at.x), Math.abs(box.y - (at.y + GAP)));
}

async function expectUnder(page: Page, place: BoardPlace): Promise<void> {
  // Whole device pixels, and a fraction of one for the outline's own place.
  await expect.poll(() => offFrom(page, place)).toBeLessThanOrEqual(1);
}

/** Waits until board A's page is drawn (x, y) from where it was in `from`. */
async function boardArrives(
  within: Page | Locator,
  from: Box,
  x: number,
  y: number,
): Promise<void> {
  await expect
    .poll(async () => {
      const now = await boxOf(within.locator(BOARD_A_FRAME));
      return Math.max(
        Math.abs(now.x - from.x - x),
        Math.abs(now.y - from.y - y),
      );
    })
    .toBeLessThanOrEqual(1);
}

/**
 * Moves what the canvas in `within` draws by (x, y). One wheel moves it 80px at
 * most, and the canvas draws the move when React gets to it.
 */
async function pan(
  page: Page,
  within: Page | Locator,
  x: number,
  y: number,
): Promise<void> {
  const from = await boxOf(within.locator(BOARD_A_FRAME));
  const steps = Math.ceil(Math.max(Math.abs(x), Math.abs(y)) / 80);
  await wheelsDelivered(
    page,
    Array.from({ length: steps }, () => ({
      deltaX: -x / steps,
      deltaY: -y / steps,
    })),
    1,
  );
  await boardArrives(within, from, x, y);
  await nextFrames(page, 2);
}

/** The box and `on`, as one painted frame has them. */
interface Frame {
  readonly box: Point;
  readonly on: Box;
}

interface FrameWindow extends Window {
  __stopFrames?: () => readonly Frame[];
}

/**
 * Records from now until the answer is called, which fails if a frame lacked
 * either: that ends the recording, and the frames before it prove nothing.
 */
async function recordFrames(
  page: Page,
  beside: string,
): Promise<() => Promise<readonly Frame[]>> {
  await page.evaluate(
    ([boxSelector, onSelector]) => {
      const frames: Frame[] = [];
      let stopped = false;
      let missing: string | null = null;
      const rect = (selector: string): DOMRect => {
        const found = document.querySelector(selector);
        if (found === null) {
          missing = selector;
          throw new Error(`nothing at ${selector}`);
        }
        return found.getBoundingClientRect();
      };
      const read = (): void => {
        const box = rect(boxSelector);
        const on = rect(onSelector);
        frames.push({
          box: { x: box.x, y: box.y },
          on: { x: on.x, y: on.y, width: on.width, height: on.height },
        });
        if (!stopped) requestAnimationFrame(read);
      };
      requestAnimationFrame(read);
      (window as FrameWindow).__stopFrames = () => {
        if (missing !== null) throw new Error(`a frame lacked ${missing}`);
        stopped = true;
        return frames;
      };
    },
    [BOX, beside] as const,
  );
  return () =>
    page.evaluate(() => (window as FrameWindow).__stopFrames?.() ?? []);
}

/** How far the box is from standing under an element of board A, as drawn. */
async function offElement(
  within: Page | Locator,
  selector: string,
): Promise<number> {
  const box = await boxOf(within.locator(BOX));
  const on = await boxOnBoard(within, "A", selector);
  return Math.max(
    Math.abs(box.x - on.x),
    Math.abs(box.y - (on.y + on.height + GAP)),
  );
}

/**
 * How far the box is from standing under the text of an element of board A,
 * which may have no box of its own.
 */
async function offText(page: Page, selector: string): Promise<number> {
  const box = await boxOf(commentBox(page));
  const frame = await boxOf(page.locator(BOARD_A_FRAME));
  const text = await board(page, "A")
    .locator(selector)
    .evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x, y, width, height, viewportWidth: innerWidth };
    });
  const scale = frame.width / text.viewportWidth;
  return Math.max(
    Math.abs(box.x - frame.x - text.x * scale),
    Math.abs(box.y - frame.y - (text.y + text.height) * scale - GAP),
  );
}

/** Waits until there is one outline, and it is on an element of board A. */
function expectOutlined(page: Page, selector: string): Promise<void> {
  return expectOutlinedOn(page, "A", selector);
}

async function expectOutlinedOn(
  page: Page,
  title: "A" | "B",
  selector: string,
): Promise<void> {
  await expect
    .poll(async () => {
      const outlines = await outline(page).all();
      if (outlines.length !== 1) return Number.POSITIVE_INFINITY;
      const on = await boxOf(outlines[0]);
      const element = await boxOnBoard(page, title, selector);
      return Math.max(
        Math.abs(on.x - element.x),
        Math.abs(on.y - element.y),
        Math.abs(on.width - element.width),
        Math.abs(on.height - element.height),
      );
    })
    .toBeLessThanOrEqual(2);
}

/** Scrolls board A's page in `within` to `top`, giving it room to if it has none. */
async function scrollBoardA(
  within: Page | Locator,
  top: number,
): Promise<void> {
  await board(within, "A")
    .locator("body")
    .evaluate((body, to) => {
      if (body.querySelector("[data-room]") === null)
        body.insertAdjacentHTML(
          "beforeend",
          '<i data-room style="position:absolute;top:900px;width:1px;height:1px"></i>',
        );
      scrollTo(0, to);
    }, top);
}

/**
 * Puts board A's name in a list of its own, 80px high with more room than that
 * before and after the name, and scrolls the list to `top`.
 */
async function listName(page: Page, top: number): Promise<void> {
  await board(page, "A")
    .locator(NAME)
    .evaluate((name, to) => {
      const list = document.createElement("div");
      list.dataset.list = "";
      list.style.cssText = "height:80px;overflow:auto";
      const before = document.createElement("div");
      before.style.height = "100px";
      const after = document.createElement("div");
      after.style.height = "300px";
      name.replaceWith(list);
      list.append(before, name, after);
      list.scrollTop = to;
    }, top);
}

/** Shows or hides the list of comments, which moves every board aside. */
async function showSidebar(page: Page, shown: boolean): Promise<void> {
  await page.evaluate(
    (open) => (window as ProbeWindow).__playProbe?.showCommentsSidebar(open),
    shown,
  );
  await expect(
    page.getByRole("complementary", { name: "Comments sidebar" }),
  ).toHaveCount(shown ? 1 : 0);
  await waitForRepaint(page);
}

/** How far board A's name reaches out of its list, in its page's pixels. */
function nameOutOfList(page: Page): Promise<number> {
  return board(page, "A")
    .locator(NAME)
    .evaluate((name) => {
      const list = name.closest("[data-list]");
      if (list === null) throw new Error("the name is in no list");
      const { top, bottom } = list.getBoundingClientRect();
      const on = name.getBoundingClientRect();
      return Math.max(top - on.top, on.bottom - bottom, 0);
    });
}

/**
 * Moves board A's name, and waits until the box has followed. It follows by an
 * answer its page gives after any that an earlier press on the line asked for,
 * so the canvas has begun by then whatever move that press makes it.
 */
async function moveNameAndFollow(page: Page): Promise<void> {
  await board(page, "A")
    .locator(NAME)
    .evaluate((name: HTMLElement) => {
      name.style.translate = "20px 0";
    });
  await expect.poll(() => offElement(page, NAME)).toBeLessThanOrEqual(1);
}

/** Takes an element out of board A's page, and answers how to put it back. */
async function takeOut(
  page: Page,
  selector: string,
): Promise<() => Promise<void>> {
  const removed = await board(page, "A")
    .locator(selector)
    .evaluateHandle((element) => {
      const { parentElement, nextSibling } = element;
      element.remove();
      return () => {
        parentElement?.insertBefore(element, nextSibling);
      };
    });
  return () => removed.evaluate((putBack) => putBack());
}

/** A ctrl + wheel zoom in at the mouse. */
async function zoomIn(page: Page): Promise<void> {
  await page.keyboard.down("Control");
  await wheelsDelivered(page, [{ deltaX: 0, deltaY: -60 }], 0);
  await page.keyboard.up("Control");
}

/** The canvas's view bar, over the top of its pane. */
function viewBar(page: Page): Locator {
  return page.getByRole("toolbar", { name: "Canvas view" });
}

/** Where the canvas's bars end, which the box stays below. */
async function barsEnd(page: Page): Promise<number> {
  const bar = await boxOf(viewBar(page));
  return bar.y + bar.height;
}

/** Whether the box is what a person sees at its own corners. */
function seenWhole(page: Page): Promise<boolean> {
  return commentBox(page).evaluate((box) => {
    const { left, top, right, bottom } = box.getBoundingClientRect();
    return [
      [left + 3, top + 3],
      [right - 3, top + 3],
      [left + 3, bottom - 3],
      [right - 3, bottom - 3],
    ].every(([x, y]) => box.contains(document.elementFromPoint(x, y)));
  });
}

/** How often board A in `within` has been asked where an element is, from now on. */
async function countLooks(
  within: Page | Locator,
): Promise<() => Promise<number>> {
  type Counting = typeof window & { looks: number };
  const root = board(within, "A").locator("html");
  await root.evaluate(() => {
    const counting = Object.assign(window, { looks: 0 });
    window.addEventListener(
      "message",
      (event: MessageEvent<{ readonly method?: string }>) => {
        if (event.data.method === "traycer/canvas/element-box")
          counting.looks += 1;
      },
    );
  });
  return () => root.evaluate(() => (window as Counting).looks);
}

/**
 * Moves board A's name, and the token under it, by putting `room` under the
 * name. What follows has taken an answer its page gave after this.
 */
async function shiftName(page: Page, room: number): Promise<void> {
  await board(page, "A")
    .locator(NAME)
    .evaluate((element: HTMLElement, pixels) => {
      element.style.marginBottom = `${pixels}px`;
    }, room);
}

test.describe("the box beside what a comment is on", () => {
  for (const target of [
    {
      on: "a board's element",
      comment: async (page: Page): Promise<Point> => {
        await commentOnName(page, "");
        return underOutline(page);
      },
    },
    {
      on: "blank canvas",
      comment: async (page: Page): Promise<Point> => {
        await openCanvas(page, "");
        await commentsToggle(page).click();
        await page.mouse.click(600, 700);
        await writeWords(page);
        return { x: 600, y: 700 };
      },
    },
  ])
    test(`stays under ${target.on} through a pan and a zoom, at the same size`, async ({
      page,
    }) => {
      const at = await target.comment(page);
      const place = await boardPlace(page, at);
      await expectUnder(page, place);
      const size = await boxOf(commentBox(page));
      await page.mouse.move(1200, 500);

      await pan(page, page, -60, -80);
      await expectUnder(page, place);

      // Beside the place and clear of the box, so that the zoom moves it.
      const panned = await placeNow(page, place);
      await page.mouse.move(panned.x - 60, panned.y + 150);
      await zoomIn(page);
      await expect
        .poll(async () => (await placeNow(page, place)).y)
        .toBeLessThan(panned.y - 10);
      await expectUnder(page, place);

      const zoomed = await boxOf(commentBox(page));
      expect([zoomed.width, zoomed.height]).toEqual([size.width, size.height]);
    });

  for (const edge of [
    {
      side: "left",
      way: -90,
      past: { x: -600, y: 0 },
      gap: (box: Box) => box.x,
      beyond: (at: Point) => at.x < -200,
    },
    {
      side: "right",
      way: 90,
      past: { x: 1500, y: 0 },
      gap: (box: Box) => 1400 - (box.x + box.width),
      beyond: (at: Point) => at.x > 1400,
    },
    {
      side: "top",
      way: 0,
      past: { x: 0, y: -600 },
      // The canvas's bars are over the top of the pane.
      gap: (box: Box, bars: number) => box.y - bars,
      beyond: (at: Point) => at.y < 0,
    },
    {
      side: "bottom",
      way: 180,
      past: { x: 0, y: 900 },
      gap: (box: Box) => 900 - (box.y + box.height),
      beyond: (at: Point) => at.y > 900,
    },
  ])
    test(`rests inside the ${edge.side} edge, whole, pointing to the element past it, and goes back under it`, async ({
      page,
    }) => {
      await commentOnName(page, "");
      const place = await boardPlace(page, await underOutline(page));
      const size = await boxOf(commentBox(page));
      const line = await boxOf(label(page));
      expect(await lineSays(commentBox(page))).toEqual(IN_VIEW);
      const bars = await barsEnd(page);
      await page.mouse.move(700, 600);

      await pan(page, page, edge.past.x, edge.past.y);

      expect(edge.beyond(await placeNow(page, place))).toBe(true);
      await expect
        .poll(async () => edge.gap(await boxOf(commentBox(page)), bars))
        .toBeCloseTo(GAP, 0);
      const resting = await boxOf(commentBox(page));
      expect([resting.width, resting.height]).toEqual([
        size.width,
        size.height,
      ]);
      expect(await seenWhole(page)).toBe(true);
      await expectPointing(commentBox(page), edge.way);
      // Saying so takes no room: the line is the size it was.
      const saying = await boxOf(label(page));
      expect([saying.width, saying.height]).toEqual([line.width, line.height]);

      await pan(page, page, -edge.past.x, -edge.past.y);

      await expectUnder(page, place);
      expect(await lineSays(commentBox(page))).toEqual(IN_VIEW);
    });

  test("stays quiet while part of a drawn item shows, with the place pressed out of view", async ({
    page,
  }) => {
    await openCanvas(page, "");
    await page.evaluate(
      (note) => (window as ProbeWindow).__playProbe?.addNote("sticky", note),
      STICKY,
    );
    await commentsToggle(page).click();
    const note = await boxOf(page.locator(STICKY_NODE));
    await page.mouse.click(note.x + 20, note.y + 30);
    await writeWords(page);
    await page.mouse.move(1200, 500);
    // The place pressed is 40px past the left edge, 60px short of the note's end.
    const left = note.width - 60;

    await pan(page, page, -(note.x + left), 0);

    // At rest at the edge, so the pan has reached the box.
    await expect
      .poll(async () => (await boxOf(commentBox(page))).x)
      .toBeCloseTo(GAP, 0);
    expect((await boxOf(page.locator(STICKY_NODE))).x).toBeCloseTo(-left, 0);
    expect(await lineSays(commentBox(page))).toEqual(IN_VIEW);

    await pan(page, page, -120, 0);

    await expectPointing(commentBox(page), -90);
  });

  // Both of the canvas's bars are there for a comment written from the select
  // tool. The box is taken to where it would lie over the view bar's buttons:
  // the right corner of a wide pane, and anywhere along the top of a narrow one.
  for (const { width, past } of [
    { width: 1400, past: { x: 1200, y: -600 } },
    { width: 460, past: { x: 0, y: -600 } },
  ])
    test(`rests below the bars of a pane ${width}px wide, and leaves their buttons in reach`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await openCanvas(page, "");
      await pickOnBoard(page, page, "A", NAME);
      await page.getByRole("button", { name: "Comment", exact: true }).click();
      await writeWords(page);
      const tools = page.getByRole("toolbar", { name: "Canvas tools" });
      await expect(tools).toBeVisible();
      await page.mouse.move(width / 2, 700);

      await pan(page, page, past.x, past.y);

      const toolsBox = await boxOf(tools);
      const bars = Math.max(toolsBox.y + toolsBox.height, await barsEnd(page));
      await expect
        .poll(async () => (await boxOf(commentBox(page))).y - bars)
        .toBeCloseTo(GAP, 0);
      const zoom = viewBar(page).getByRole("button", { name: /, zoom$/ });
      const before = await zoom.innerText();
      const button = await boxOf(zoom);
      // By its place, so that the press lands on whatever is drawn there.
      await page.mouse.click(
        button.x + button.width / 2,
        button.y + button.height / 2,
      );
      await page.getByRole("menuitem", { name: /^Zoom out/ }).click();
      await expect(zoom).not.toHaveText(before);
    });

  // `display: contents` leaves an element no box, and its text stays on show.
  // Not the name, whose text the fixture's pin covers.
  for (const when of [
    "from the first press",
    "once it becomes so",
    // Visibility is inherited, so what paints it is its own.
    "visible in a hidden parent",
  ] as const)
    test(`stays under an element that has no box of its own, ${when}`, async ({
      page,
    }) => {
      const token = '[data-tid="token"]';
      await openCanvas(page, "");
      const loseBox = (): Promise<void> =>
        board(page, "A")
          .locator(token)
          .evaluate((element: HTMLElement, hidesParent) => {
            element.style.display = "contents";
            if (!hidesParent || element.parentElement === null) return;
            element.parentElement.style.visibility = "hidden";
            element.style.visibility = "visible";
          }, when === "visible in a hidden parent");
      if (when !== "once it becomes so") await loseBox();
      await commentsToggle(page).click();
      // The text's place: the element itself has none to ask for.
      const text = await board(page, "A")
        .locator(token)
        .evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const { x, y, width, height } = range.getBoundingClientRect();
          return { x: x + width / 2, y: y + height / 2, pageWidth: innerWidth };
        });
      const frame = await boxOf(page.locator(BOARD_A_FRAME));
      const scale = frame.width / text.pageWidth;
      await page.mouse.click(
        frame.x + text.x * scale,
        frame.y + text.y * scale,
      );
      await writeWords(page);
      await expect.poll(() => offText(page, token)).toBeLessThanOrEqual(1);
      if (when === "once it becomes so") await loseBox();
      const before = await boxOf(commentBox(page));

      await shiftName(page, 40);

      // The box follows the text, so its page has answered for it as it is.
      await expect
        .poll(async () => (await boxOf(commentBox(page))).y)
        .not.toBe(before.y);
      await expect.poll(() => offText(page, token)).toBeLessThanOrEqual(1);
      expect(await lineSays(commentBox(page))).toEqual(IN_VIEW);
    });

  test("stays below an element that nears the bottom, and never jumps over it", async ({
    page,
  }) => {
    await commentOnName(page, "");
    const place = await boardPlace(page, await underOutline(page));
    await page.mouse.move(1200, 400);
    const tops = [(await boxOf(commentBox(page))).y];

    for (let step = 0; step < 14; step += 1) {
      await pan(page, page, 0, 40);
      tops.push((await boxOf(commentBox(page))).y);
    }

    // Still in view, with no room under it for the box.
    const at = await placeNow(page, place);
    expect(at.y).toBeGreaterThan(800);
    expect(at.y).toBeLessThan(900);
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
    const last = await boxOf(commentBox(page));
    expect(900 - (last.y + last.height)).toBeCloseTo(GAP, 0);
  });

  test("opens above an element with no room under it, and stays above when room comes", async ({
    page,
  }) => {
    await openCanvas(page, "");
    await commentsToggle(page).click();
    await page.mouse.move(1200, 400);
    await pan(page, page, 0, 520);
    await clickName(page, page);
    const offAbove = async (): Promise<number> => {
      const box = await boxOf(commentBox(page));
      const on = await boxOf(outline(page));
      return Math.abs(box.y + box.height + GAP - on.y);
    };
    await expect.poll(offAbove).toBeLessThanOrEqual(1);
    await page.mouse.move(1200, 400);

    await pan(page, page, 0, -400);

    await expect.poll(offAbove).toBeLessThanOrEqual(1);
  });
});

test.describe("the box and its pane", () => {
  /** The canvas twice, with a comment on the name in the first. */
  async function commentInFirstPane(page: Page): Promise<Locator> {
    const writing = (await openTwoPanes(page)).nth(0);
    await commentsToggle(page).first().click();
    await clickName(page, writing);
    return writing;
  }

  test("takes its place from its own pane's copy of a board scrolled differently in each", async ({
    page,
  }) => {
    const writing = await commentInFirstPane(page);
    const beside = page.locator("[data-fixture-pane]").nth(1);
    await expect.poll(() => offElement(writing, NAME)).toBeLessThanOrEqual(1);
    const rest = await boxOf(commentBox(page));
    const stop = await recordFrames(page, BOARD_A_FRAME);

    // A step and two painted frames at a time, so that the other view reports
    // its copy many times after this one last looked at its own.
    for (let step = 1; step <= 25; step += 1) {
      await scrollBoardA(beside, step * 10);
      await nextFrames(page, 2);
    }
    // Asked twice more, so the other view has had its answer for where the
    // scroll ended: it is not asked again before the last answer is in.
    const looks = await countLooks(beside);
    await expect.poll(looks).toBeGreaterThanOrEqual(2);
    await nextFrames(page, 2);

    const frames = await stop();
    expect(frames.length).toBeGreaterThan(20);
    expect(
      frames.filter(({ box }) => box.x !== rest.x || box.y !== rest.y),
    ).toEqual([]);

    await scrollBoardA(writing, 60);

    await expect.poll(() => offElement(writing, NAME)).toBeLessThanOrEqual(1);
    expect((await boxOf(commentBox(page))).y).toBeLessThan(rest.y - 20);
  });

  test("stays inside its own pane when the canvas is in two", async ({
    page,
  }) => {
    const writing = await commentInFirstPane(page);
    const pane = await boxOf(writing);
    const edge = pane.x + pane.width;
    await page.mouse.move(pane.x + 300, 800);

    await pan(page, writing, 900, 0);

    // The element is past the divider, under the other pane.
    expect((await boxOf(outline(writing))).x).toBeGreaterThan(edge);
    await expect
      .poll(async () => {
        const box = await boxOf(commentBox(page));
        return edge - (box.x + box.width);
      })
      .toBeCloseTo(GAP, 0);

    await pan(page, writing, -1800, 0);

    await expect
      .poll(async () => (await boxOf(commentBox(page))).x - pane.x)
      .toBeCloseTo(GAP, 0);
  });

  test("is no wider than a pane narrower than itself", async ({ page }) => {
    const writing = await commentInFirstPane(page);

    await page.setViewportSize({ width: 640, height: 900 });

    const pane = await boxOf(writing);
    await expect
      .poll(async () => (await boxOf(commentBox(page))).width)
      .toBeCloseTo(pane.width - 2 * GAP, 0);
    const box = await boxOf(commentBox(page));
    expect(box.x).toBeGreaterThanOrEqual(pane.x);
    expect(box.x + box.width).toBeLessThanOrEqual(pane.x + pane.width);
  });

  test("keeps its height in a low pane, and scrolls inside itself in one too low for it under the bars", async ({
    page,
  }) => {
    await commentOnName(page, "");
    const place = await boardPlace(page, await underOutline(page));
    const bars = await barsEnd(page);
    const height = async (): Promise<number> =>
      (await boxOf(commentBox(page))).height;
    const full = await height();
    // Room for the bars, the box and the gap over and under it, and no more.
    const lowest = Math.ceil(bars + full + 2 * GAP);

    await page.setViewportSize({ width: 1400, height: lowest });

    await expect
      .poll(async () => (await boxOf(commentBox(page))).y - bars)
      .toBeCloseTo(GAP, 0);
    expect(await height()).toBe(full);

    await page.setViewportSize({ width: 1400, height: lowest - 10 });

    await expect.poll(height).toBeCloseTo(lowest - 10 - bars - 2 * GAP, 0);

    await page.setViewportSize({ width: 1400, height: 130 });

    await expect.poll(height).toBeCloseTo(130 - bars - 2 * GAP, 0);
    const submit = commentBox(page).getByRole("button", { name: "Comment" });
    await expect(submit).not.toBeInViewport({ ratio: 1 });
    const box = await boxOf(commentBox(page));
    const before = await placeNow(page, place);
    // Over the label, above what scrolls in the field.
    await page.mouse.move(box.x + 100, box.y + 10);

    await wheelsDelivered(page, [{ deltaX: 0, deltaY: 80 }], 0);

    await expect(submit).toBeInViewport({ ratio: 1 });
    await nextFrames(page, 3);
    expect(await placeNow(page, place)).toEqual(before);
  });
});

test.describe("the box's label", () => {
  test("names the element and its board, and pressed brings it back with the keyboard still in the comment", async ({
    page,
  }) => {
    await commentOnName(page, "");
    await expect(label(page)).toContainText('div "A"');
    await expect(label(page)).toContainText("· A");
    const place = await boardPlace(page, await underOutline(page));
    await page.mouse.move(700, 600);
    await pan(page, page, -900, 0);
    expect((await placeNow(page, place)).x).toBeLessThan(0);
    await expectPointing(commentBox(page), -90);

    await label(page).click();

    await expect
      .poll(async () => (await placeNow(page, place)).x)
      .toBeGreaterThan(0);
    await expectUnder(page, place);
    expect(await lineSays(commentBox(page))).toEqual(IN_VIEW);
    await expect(field(page)).toBeFocused();
    await page.keyboard.type(" more");
    await expect(field(page)).toHaveText(`${WORDS} more`);
  });

  for (const view of [
    { where: "on the canvas", enter: () => Promise.resolve() },
    {
      where: "in full view",
      enter: async (page: Page) => {
        // The board as wide as a low window, so that the stage can scroll.
        await page.setViewportSize({ width: 1400, height: 700 });
        await page.getByRole("button", { name: "Play A fullscreen" }).click();
        await page.getByRole("button", { name: "Fill width" }).click();
      },
    },
  ])
    test(`pressed scrolls the list that its element is past, and moves nothing else, ${view.where}`, async ({
      page,
    }) => {
      await commentOnName(page, "");
      await view.enter(page);
      await listName(page, 300);
      expect(await nameOutOfList(page)).toBeGreaterThan(0);
      await waitForViewportSteady(page);
      const drawn = await boxOf(page.locator(BOARD_A_FRAME));
      await waitForRepaint(page);

      await label(page).click();

      await expect.poll(() => nameOutOfList(page)).toBe(0);
      await expect(field(page)).toBeFocused();
      await moveNameAndFollow(page);
      await waitForViewportSteady(page);
      expect(await boxOf(page.locator(BOARD_A_FRAME))).toEqual(drawn);
    });

  test("pressed brings both the element in its list and the canvas panned away", async ({
    page,
  }) => {
    await commentOnName(page, "");
    await listName(page, 300);
    await page.mouse.move(700, 600);
    await pan(page, page, -900, 0);

    await label(page).click();

    await expect.poll(() => nameOutOfList(page)).toBe(0);
    await expect
      .poll(async () => (await boxOnBoard(page, "A", NAME)).x)
      .toBeGreaterThan(0);
    await expect.poll(() => offElement(page, NAME)).toBeLessThanOrEqual(1);
    await expect(field(page)).toBeFocused();
  });

  test("pressed with its element in view in its list moves neither the list nor the canvas", async ({
    page,
  }) => {
    await commentOnName(page, "");
    // All of the name is in the list, above its middle.
    await listName(page, 80);
    const drawn = await boxOf(page.locator(BOARD_A_FRAME));

    await label(page).click();

    await moveNameAndFollow(page);
    await waitForViewportSteady(page);
    const list = board(page, "A").locator("[data-list]");
    expect(await list.evaluate((element) => element.scrollTop)).toBe(80);
    expect(await boxOf(page.locator(BOARD_A_FRAME))).toEqual(drawn);
  });

  test("leaves the canvas where it is once the comment is closed before its page has answered a press on the line", async ({
    page,
  }) => {
    await installAnswerHold(page);
    await openCanvas(page, "");
    await commentsToggle(page).click();
    // With nothing typed, so that Escape closes it with no question.
    await pickOnBoard(page, page, "A", NAME);
    await expect(field(page)).toBeFocused();
    // Board A off the pane, and board B still on it.
    await page.mouse.move(700, 600);
    await pan(page, page, -450, 0);
    await waitForViewportSteady(page);
    const away = await boxOf(page.locator(BOARD_A_FRAME));
    await holdAnswers(page, "drawn");
    await label(page).click();
    await waitForHeldAnswer(page);
    await page.keyboard.press("Escape");
    await expect(commentBox(page)).toHaveCount(0);

    await releaseAnswers(page);

    // A board answers in turn, so the app has the press's answer by the time
    // this one outlines an element.
    await hoverUntilOutlined(page, page, () => boxOnBoard(page, "B", NAME));
    await waitForViewportSteady(page);
    expect(await boxOf(page.locator(BOARD_A_FRAME))).toEqual(away);
  });

  test("leaves the reader on the page of the canvas they turned to before the board's page answered a press on the line", async ({
    page,
  }) => {
    await installAnswerHold(page);
    await openTwoPagedCanvas(page);
    // From the select tool, so that the pages menu is there.
    await pickOnBoard(page, page, "A", NAME);
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await writeWords(page);
    // Board A off the pane, so that the answer has the canvas to move.
    await page.mouse.move(700, 600);
    await pan(page, page, -900, 0);
    const pages = page.getByRole("button", { name: "Pages", exact: true });
    await holdBoardAnswers(page, "drawn", "A");
    await label(page).click();
    await waitForHeldAnswer(page);
    await turnTo(page, "Page 2");

    await releaseAnswers(page);

    // A board answers in turn, so the app has the press's answer by the time
    // this one outlines an element.
    await hoverUntilOutlined(page, page, () => boxOnBoard(page, "B", NAME));
    await expect(pages).toHaveText("Page 2");
    await expect(field(page)).toHaveText(WORDS);
  });

  /**
   * The line of a comment on board A, off the pane, pressed, with A's page yet
   * to answer. `before` sets the canvas up.
   */
  async function pressLineWhileAHolds(
    page: Page,
    before: () => Promise<unknown>,
  ): Promise<void> {
    await installAnswerHold(page);
    await openCanvas(page, "");
    await before();
    // From the select tool, so that the pages menu is there.
    await pickOnBoard(page, page, "A", NAME);
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await writeWords(page);
    await page.mouse.move(700, 600);
    await pan(page, page, -450, 0);
    await waitForViewportSteady(page);
    await holdBoardAnswers(page, "drawn", "A");
    await label(page).click();
    await waitForHeldAnswer(page);
  }

  /** Lets A's answer arrive, and expects `title`'s board where it was. */
  async function expectAnswerMovesNothing(
    page: Page,
    title: "A" | "B",
  ): Promise<void> {
    const frame = page.locator(`iframe[title="${title}"]`);
    await waitForViewportSteady(page);
    const drawn = await boxOf(frame);

    await releaseAnswers(page);

    await nextFrames(page, 2);
    await waitForViewportSteady(page);
    expect(await boxOf(frame)).toEqual(drawn);
    await expect(field(page)).toHaveText(WORDS);
  }

  test("stays on the thread opened on another board before the commented board's page answered a press on the line", async ({
    page,
  }) => {
    await pressLineWhileAHolds(page, () => showSidebar(page, true));
    await page
      .getByRole("complementary", { name: "Comments sidebar" })
      .getByRole("button", { name: /^Pin 2, / })
      .click();
    await expect(board(page, "B").locator(NAME)).toBeInViewport();

    await expectAnswerMovesNothing(page, "B");
  });

  for (const since of [
    {
      what: "a full view was opened and closed",
      act: async (page: Page): Promise<void> => {
        await page.getByRole("button", { name: "Play B fullscreen" }).click();
        await expect(
          page.getByRole("button", { name: "Choose board" }),
        ).toHaveText("B");
        await page.getByRole("button", { name: "Back to canvas" }).click();
      },
    },
    {
      what: "a board was played",
      act: async (page: Page): Promise<void> => {
        await page.getByRole("button", { name: "Play B on canvas" }).click();
        await expect(
          page.getByRole("button", { name: "Stop B (Escape)" }),
        ).toHaveCount(1);
      },
    },
  ])
    test(`leaves the canvas where it is when ${since.what} before the board's page answered a press on the line`, async ({
      page,
    }) => {
      await pressLineWhileAHolds(page, () => Promise.resolve());

      await since.act(page);

      await expectAnswerMovesNothing(page, "A");
    });

  // A board's page ends at its frame, well inside the canvas's pane.
  test("says out of view, with no arrow, of an element its board's page is scrolled past, while its place is in the pane", async ({
    page,
  }) => {
    await commentOnName(page, "");

    await scrollBoardA(page, 230);

    await expect.poll(() => lineSays(commentBox(page))).toEqual(NOT_SHOWN);
    const name = await boxOnBoard(page, "A", NAME);
    const frame = await boxOf(page.locator(BOARD_A_FRAME));
    expect(name.y + name.height).toBeLessThan(frame.y);
    expect(name.y).toBeGreaterThan(await barsEnd(page));

    await scrollBoardA(page, 0);

    await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);
  });

  /** Scrolls the list that `listName` puts board A's name in. */
  async function scrollNameList(page: Page, top: number): Promise<void> {
    await board(page, "A")
      .locator("[data-list]")
      .evaluate((list, to) => {
        list.scrollTop = to;
      }, top);
  }

  for (const shape of SHAPES_BEYOND_THEIR_DRAWING)
    test(`does not say out of view of a shape ${shape.shape}, while its drawing is out of its list`, async ({
      page,
    }) => {
      await commentOnName(page, "");
      const name = board(page, "A").locator(NAME);
      await drawInstead(name, shape);
      // As a drawing that ends at its box it is cut off, and said to be.
      await clipDrawing(name, "hidden");
      await expect.poll(() => lineSays(commentBox(page))).toEqual(NOT_SHOWN);

      await clipDrawing(name, "visible");

      await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);
    });

  // The board answers the press with where the scroll has left the element,
  // before its browser has seen it there.
  test("says nothing of an element from the board's answer to a press on its line that scrolls it back", async ({
    page,
  }) => {
    await commentOnName(page, "");
    await listName(page, 100);
    const answers = await recordPlaceAnswers(page, board(page, "A"));
    await scrollNameList(page, 0);
    await expect.poll(() => lineSays(commentBox(page))).toEqual(NOT_SHOWN);
    const stop = await recordBox(page);

    await label(page).click();

    const toPress = async () =>
      (await answers()).find(
        ({ method }) => method === "traycer/canvas/keep-element-in-view",
      );
    await expect.poll(toPress).toBeDefined();
    const kept = await toPress();
    if (kept === undefined) throw new Error("the press was not answered");
    expect(kept.cutOff).toBe(false);
    expect(await nameOutOfList(page)).toBe(0);
    expect(kept.box).toEqual(
      await board(page, "A")
        .locator(NAME)
        .evaluate((name) => {
          const { x, y, width, height } = name.getBoundingClientRect();
          return { x, y, width, height };
        }),
    );
    // Until the line has asked afresh, and been answered.
    await expect
      .poll(async () =>
        (await answers()).some(
          ({ watchesSight, receipt }) =>
            watchesSight === true && receipt > kept.receipt,
        ),
      )
      .toBe(true);
    await nextFrames(page, 2);
    const frames = await stop();
    const since = frames.filter(({ received }) => received >= kept.receipt);
    expect(since.length).toBeGreaterThan(1);
    expect(since.filter(({ notice }) => notice !== "")).toEqual([]);
  });

  // The page watches by what scrolls inside it. The canvas's pane can hide the
  // element too, which the line says by its arrow, and takes nothing from
  // what the page sees.
  test("has a board's page answer that an element is cut off only by what scrolls inside it, where the pane hides it too", async ({
    page,
  }) => {
    await commentOnName(page, "");
    await listName(page, 100);
    const pane = await boxOf(page.locator("[data-canvas-surface]"));
    const name = await boxOnBoard(page, "A", NAME);
    await pan(page, page, pane.x - name.x - name.width - 20, 0);
    const frame = await boxOf(page.locator(BOARD_A_FRAME));
    expect(frame.x + frame.width).toBeGreaterThan(pane.x + 40);
    const answers = await recordPlaceAnswers(page, board(page, "A"));
    const toLine = async () =>
      (await answers())
        .filter(({ watchesSight }) => watchesSight === true)
        .at(-1);

    await scrollNameList(page, 0);

    await expect.poll(toLine).toMatchObject({ cutOff: true });

    await scrollNameList(page, 100);

    await expect.poll(toLine).toMatchObject({ cutOff: false });
  });

  // The page says when what it sees of the element changes, and the line asks
  // then rather than at its next poll.
  test("says what its board's page sees of the element as the page tells of it", async ({
    page,
  }) => {
    await installPollHold(page);
    await commentOnName(page, "");
    await listName(page, 100);
    const answers = await recordPlaceAnswers(page, board(page, "A"));
    await expect
      .poll(async () =>
        (await answers()).some(({ watchesSight }) => watchesSight === true),
      )
      .toBe(true);
    await holdPolls(page, true);
    const reports = await recordPageReports(page);
    const kinds = async () => (await reports()).map(({ kind }) => kind);

    await scrollNameList(page, 0);

    await expect.poll(kinds).toEqual(["sight"]);
    await expect.poll(() => lineSays(commentBox(page))).toEqual(NOT_SHOWN);

    await scrollNameList(page, 100);

    await expect.poll(kinds).toEqual(["sight", "sight"]);
    await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);
  });

  interface SubjectWindow extends Window {
    __subjects?: (string | null)[];
  }

  // The press scrolls to the element, which takes what the page saw of it. Its
  // list still shuts it in, and it is to be said cut off again.
  test("says again that an element is cut off, which the press on its line could not bring back", async ({
    page,
  }) => {
    await installPollHold(page);
    await commentOnName(page, "");
    await listName(page, 100);
    await board(page, "A")
      .locator("[data-list]")
      .evaluate((list: HTMLElement) => {
        list.style.height = "0px";
      });
    await expect.poll(() => lineSays(commentBox(page))).toEqual(NOT_SHOWN);
    const answers = await recordPlaceAnswers(page, board(page, "A"));
    const reports = await recordPageReports(page);
    await holdPolls(page, true);
    // Every change of what the box says became of its element, painted or not.
    await commentBox(page).evaluate((box) => {
      const said = [box.getAttribute("data-subject")];
      new MutationObserver(() => {
        const now = box.getAttribute("data-subject");
        if (now !== said.at(-1)) said.push(now);
      }).observe(box, { attributeFilter: ["data-subject"] });
      Object.assign(window, { __subjects: said });
    });

    await label(page).click();

    // Off at the press's answer, and on again at the page's next word.
    await expect
      .poll(() =>
        page.evaluate(() => (window as SubjectWindow).__subjects ?? []),
      )
      .toEqual(["not-shown", null, "not-shown"]);
    expect(
      (await answers())
        .filter(
          ({ method }) => method === "traycer/canvas/keep-element-in-view",
        )
        .map(({ cutOff }) => cutOff),
    ).toEqual([false]);
    expect((await reports()).map(({ kind }) => kind)).toEqual(["sight"]);
  });

  test("keeps its board's page watching as the board goes off show and back", async ({
    page,
  }) => {
    await commentOnName(page, "");
    await listName(page, 100);
    await scrollNameList(page, 0);
    await expect.poll(() => lineSays(commentBox(page))).toEqual(NOT_SHOWN);
    const answers = await recordPlaceAnswers(page, board(page, "A"));
    const toLine = async () =>
      (await answers()).filter(({ watchesSight }) => watchesSight === true);
    const document = board(page, "A").locator("html");
    await document.evaluate(() => {
      window.addEventListener(
        "message",
        (event: MessageEvent<{ readonly method?: unknown } | null>) => {
          if (event.data?.method === "traycer/canvas/stop-watching-sight")
            window.document.documentElement.dataset.stopped = "";
        },
      );
    });
    const shown = page.getByRole("button", { name: "Choose board" });
    await page.getByRole("button", { name: "Play B fullscreen" }).click();
    await expect(shown).toHaveText("B");

    await page.getByRole("button", { name: "Previous board" }).click();

    await expect(shown).toHaveText("A");
    const onShow = (await toLine()).length;
    await expect
      .poll(async () => (await toLine()).length)
      .toBeGreaterThan(onShow + 1);
    expect((await toLine()).filter(({ cutOff }) => !cutOff)).toEqual([]);
    await expect(document).not.toHaveAttribute("data-stopped");
    expect(await lineSays(commentBox(page))).toEqual(NOT_SHOWN);
  });

  test("brings the element back from another board's full view", async ({
    page,
  }) => {
    await commentOnName(page, "");
    const place = await boardPlace(page, await underOutline(page));
    const shown = page.getByRole("button", { name: "Choose board" });
    await page.getByRole("button", { name: "Play B fullscreen" }).click();
    await expect(shown).toHaveText("B");
    await expect.poll(() => lineSays(commentBox(page))).toEqual(NOT_SHOWN);

    await label(page).click();

    await expect(shown).toHaveText("A");
    await expectUnder(page, place);
    expect(await lineSays(commentBox(page))).toEqual(IN_VIEW);
    await expect(field(page)).toBeFocused();
  });

  /** The canvas with board B on a page of its own, turned to it. */
  async function openOnSecondPage(page: Page): Promise<void> {
    await turnTo(page, "Page 2");
    await expect(board(page, "B").locator(NAME)).toHaveText("B");
  }

  async function turnTo(page: Page, name: "Page" | "Page 2"): Promise<void> {
    const pages = page.getByRole("button", { name: "Pages", exact: true });
    await pages.click();
    await page.getByRole("button", { name, exact: true }).click();
    // The closed menu hands the keyboard to its button from a timer. A press
    // before that could have the button take it back from the box.
    await expect(pages).toBeFocused();
  }

  /** As `openCanvas`, with only the first page's board there to wait for. */
  async function openTwoPagedCanvas(page: Page): Promise<void> {
    await serveBoardsFromPage(page, "");
    await page.goto(`${fixture("canvas-play")}?twoPages`);
    await page.waitForFunction(
      () => (window as ProbeWindow).__playProbe?.ready === true,
    );
    await expect(board(page, "A").locator(NAME)).toHaveText("A");
  }

  test("says it is on another page while full view shows a board there, and pressed shows its board", async ({
    page,
  }) => {
    await openTwoPagedCanvas(page);
    // From the select tool, so that the pages menu is there.
    await pickOnBoard(page, page, "A", NAME);
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await writeWords(page);
    await openOnSecondPage(page);
    const shown = page.getByRole("button", { name: "Choose board" });
    await page.getByRole("button", { name: "Play B fullscreen" }).click();
    await expect(shown).toHaveText("B");
    await expect.poll(() => lineSays(commentBox(page))).toEqual(ANOTHER_PAGE);

    await label(page).click();

    await expect(shown).toHaveText("A");
    await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);
    await expect.poll(() => offElement(page, NAME)).toBeLessThanOrEqual(1);
    await expect(field(page)).toBeFocused();

    await page.getByRole("button", { name: "Back to canvas" }).click();

    // The press turned the canvas to the board's page too.
    await expect(
      page.getByRole("button", { name: "Pages", exact: true }),
    ).toHaveText("Page");
    await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);
    await expect.poll(() => offElement(page, NAME)).toBeLessThanOrEqual(1);
    await expect(field(page)).toHaveText(WORDS);
  });

  // A board stepped to in full view can be on a page the canvas underneath has
  // not turned to, and the press has less to do, or nothing, in full view.
  for (const element of [
    { stands: "in view", scrolledBy: 0 },
    { stands: "scrolled out of it", scrolledBy: 800 },
  ])
    test(`turns the canvas underneath to the comment's page as the line is pressed in full view, its element ${element.stands}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1400, height: 500 });
      await openTwoPagedCanvas(page);
      await page.getByRole("button", { name: "Play A fullscreen" }).click();
      await page.getByRole("button", { name: "Next board" }).click();
      await expect(
        page.getByRole("button", { name: "Choose board" }),
      ).toHaveText("B");
      await page.getByRole("button", { name: "Fill width" }).click();
      await commentsToggle(page).first().click();
      await pickOnBoard(page, page, "B", NAME);
      await writeWords(page);
      await page.mouse.move(1300, 450);
      await wheelsDelivered(
        page,
        [{ deltaX: 0, deltaY: element.scrolledBy }],
        0,
      );
      await expect
        .poll(async () => (await lineSays(commentBox(page))).notice)
        .toBe(element.scrolledBy === 0 ? null : "Out of view");

      await label(page).click();

      await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);
      await page.getByRole("button", { name: "Back to canvas" }).click();
      // The canvas is on the second page, B's: A, on the first, is not drawn.
      await expect(page.locator('iframe[title="B"]')).toBeVisible();
      await expect(page.locator('iframe[title="A"]')).toBeHidden();
      await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);
    });

  /** Plays board A and stops it: its page then stays loaded off show too. */
  async function keepBoardA(page: Page): Promise<void> {
    const play = page.getByRole("button", { name: "Play A on canvas" });
    await play.click();
    await page.getByRole("button", { name: "Stop A (Escape)" }).click();
    await expect(play).toHaveCount(1);
  }

  /** A press on board A's name, up to the description its comment waits for. */
  async function pressNameAndHoldItsDescription(page: Page): Promise<void> {
    await holdBoardAnswers(page, "textSnapshot", "A");
    const at = await pointOnBoard(page, "A", NAME);
    await page.mouse.click(at.x, at.y);
    await waitForHeldAnswer(page);
  }

  // Turning the canvas lets go of what was selected on the board, and its page
  // has yet to describe what the box would be about.
  test("opens no box for a board that a teammate moves to another page while its page describes what was pressed", async ({
    page,
  }) => {
    await installAnswerHold(page);
    await serveBoardsFromPage(page, "");
    await page.goto(`${fixture("canvas-play")}?threeBoards`);
    await page.waitForFunction(
      () => (window as ProbeWindow).__playProbe?.ready === true,
    );
    await expect(board(page, "A").locator(NAME)).toHaveText("A");
    await keepBoardA(page);
    await commentsToggle(page).click();
    await pressNameAndHoldItsDescription(page);
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.changeAsTeammate({
        boards: { "boards/a.html": { page: "page-2" } },
        order: ["boards/a.html", "boards/b.html", "boards/c.html"],
      }),
    );
    await expect(page.locator(BOARD_A_FRAME)).toBeHidden();

    await releaseAnswers(page);

    // Another board's page answers after: the app is done with A's by then.
    await hoverUntilOutlined(page, page, () => boxOnBoard(page, "C", NAME));
    await expect(commentBox(page)).toHaveCount(0);
  });

  test("asks nothing, and keeps the comment being written, when a board pressed before its line turned the canvas is described after", async ({
    page,
  }) => {
    await installAnswerHold(page);
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      void dialog.dismiss();
    });
    await openTwoPagedCanvas(page);
    await openOnSecondPage(page);
    await pickOnBoard(page, page, "B", NAME);
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await writeWords(page);
    await turnTo(page, "Page");
    await keepBoardA(page);
    await commentsToggle(page).click();
    // Board B's page is asked for again as the canvas turns back to it. Kept
    // from the app, it has nothing to say before board A's page does.
    const waiting: (() => void)[] = [];
    await page.route(/\/b\.html/, async (route) => {
      await new Promise<void>((resolve) => waiting.push(resolve));
      await route.fallback();
    });
    await pressNameAndHoldItsDescription(page);
    await label(page).click();
    await expect(page.locator(BOARD_A_FRAME)).toBeHidden();

    await releaseAnswers(page);
    await expect.poll(() => waiting.length).toBeGreaterThan(0);
    for (const serve of waiting) serve();

    // B's page is up well after the app is done with A's answer.
    await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);
    expect(asked).toEqual([]);
    await expect(field(page)).toHaveText(WORDS);
  });

  // The first comment on an element with no id writes one into its live page,
  // and a board that is not on show has none: the comment waits for the person.
  test("keeps a first comment on an element with no id sent from another page of the canvas, saying to go back, and saves it there once back", async ({
    page,
  }) => {
    await openCanvas(page, "?savesInBackground");
    // From the select tool, so that the pages menu is there.
    await pickOnBoard(page, page, "A", "#unmarked");
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await writeWords(page);
    const send = commentBox(page).getByRole("button", {
      name: "Comment",
      exact: true,
    });
    const pages = page.getByRole("button", { name: "Pages", exact: true });
    await pages.click();
    await page.getByRole("button", { name: "New page" }).click();
    // The closed menu hands the keyboard to its button from a timer. A press
    // before that could have the button take it back from the box.
    await expect(pages).toBeFocused();
    await expect.poll(() => lineSays(commentBox(page))).toEqual(ANOTHER_PAGE);

    await send.click();

    await expect(commentBox(page).getByRole("alert")).toHaveText(
      "Go back to the element to send this. Your text is kept.",
    );
    await expect(field(page)).toHaveText(WORDS);

    await label(page).click();
    await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);
    await send.click();

    await expect(commentBox(page)).toHaveCount(0);
    // The pin's spot, its top right, is on the element's.
    const pin = page.getByRole("button", { name: /^Open comment 3/ });
    await expect
      .poll(async () => {
        const spot = await pin.boundingBox();
        if (spot === null) return Number.POSITIVE_INFINITY;
        const on = await boxOnBoard(page, "A", "#unmarked");
        return Math.hypot(spot.x + spot.width - on.x - on.width, spot.y - on.y);
      })
      .toBeLessThanOrEqual(2);
  });

  /**
   * A first comment on `#unmarked`, sent, and left for board B on the canvas's
   * other page by way of full view before the computer answers about its id.
   * Answers the questions asked so far, each one dismissed.
   */
  async function leaveBeforeIdIsRefused(
    page: Page,
  ): Promise<readonly string[]> {
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      void dialog.dismiss();
    });
    await openTwoPagedCanvas(page);
    await commentsToggle(page).click();
    await pickOnBoard(page, page, "A", "#unmarked");
    await writeWords(page);
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.holdNextIdWrite(),
    );
    await commentBox(page)
      .getByRole("button", { name: "Comment", exact: true })
      .click();
    await page.waitForFunction(
      () => (window as ProbeWindow).__playProbe?.isIdWriteHeld() === true,
    );
    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await page.getByRole("button", { name: "Next board" }).click();
    await expect(page.getByRole("button", { name: "Choose board" })).toHaveText(
      "B",
    );
    return asked;
  }

  /** Board B is shown in place of A, on the canvas's page still. */
  async function expectAwayOnB(page: Page): Promise<void> {
    await expectSays(commentBox(page), NOT_SHOWN, GO_BACK);
  }

  async function refuseId(page: Page): Promise<void> {
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.refuseHeldIdWrite(),
    );
    await expectAwayOnB(page);
  }

  /** A pick on board B, which must ask before it takes the words. */
  async function expectAskedOnB(
    page: Page,
    asked: readonly string[],
    times: number,
  ): Promise<void> {
    await pickOnBoard(page, page, "B", NAME);
    await expect.poll(() => asked.length).toBe(times);
    expect(asked.at(-1)).toContain("Discard this comment draft?");
    await expect(field(page)).toHaveText(WORDS);
    await expectAwayOnB(page);
  }

  // The board is written anew, without the id, before the computer says it has
  // written that: looked for, it is not there. So the element is lost, wherever
  // its reader goes.
  for (const trips of [
    { away: 0, after: "with its reader there all along" },
    { away: 1, after: "after its reader has been to another page" },
    { away: 2, after: "after its reader has been to another page twice" },
  ])
    test(`asks to select again an element whose written id a rewrite removed, ${trips.after}, and takes the words to it with no question`, async ({
      page,
    }) => {
      const asked: string[] = [];
      page.on("dialog", (dialog) => {
        asked.push(dialog.message());
        void dialog.dismiss();
      });
      await openTwoPagedCanvas(page);
      // From the select tool, so that the pages menu is there.
      await pickOnBoard(page, page, "A", "#unmarked");
      await page.getByRole("button", { name: "Comment", exact: true }).click();
      await writeWords(page);
      await page.evaluate(() =>
        (window as ProbeWindow).__playProbe?.holdNextIdWrite(),
      );
      await commentBox(page)
        .getByRole("button", { name: "Comment", exact: true })
        .click();
      await page.waitForFunction(
        () => (window as ProbeWindow).__playProbe?.isIdWriteHeld() === true,
      );
      await page.evaluate(() =>
        (window as ProbeWindow).__playProbe?.rewriteBoardA(),
      );
      await expect(board(page, "A").locator(NAME)).toHaveText("A2");
      await page.evaluate(() =>
        (window as ProbeWindow).__playProbe?.answerHeldIdWrite(),
      );
      await expectSays(commentBox(page), NOT_FOUND, SELECT_AGAIN);

      for (let trip = 0; trip < trips.away; trip += 1) {
        await turnTo(page, "Page 2");
        await expectSays(commentBox(page), ANOTHER_PAGE, GO_BACK);
        await turnTo(page, "Page");
        await expectSays(commentBox(page), NOT_FOUND, SELECT_AGAIN);
      }
      await commentsToggle(page).click();
      await pickOnBoard(page, page, "A", "#unmarked");

      await expectSays(commentBox(page), IN_VIEW, null);
      await expect(field(page)).toHaveText(WORDS);
      expect(asked).toEqual([]);
    });

  // A first comment's id can be refused after the reader has gone on. What is
  // picked there then is another comment, asked about.
  test("asks before a pick on another board takes a first comment whose id was refused after its reader went on there", async ({
    page,
  }) => {
    const asked = await leaveBeforeIdIsRefused(page);

    await refuseId(page);

    await expectAskedOnB(page, asked, 1);

    // The computer's refusal stands, so back there the next pick is asked for.
    await page.getByRole("button", { name: "Previous board" }).click();
    await expectSays(commentBox(page), IN_VIEW, SELECT_AGAIN);
    // Outlined again with its board, it gets no second outline under the pointer.
    await expectOutlined(page, "#unmarked");
    const commented = await pointOnBoard(page, "A", "#unmarked");
    await page.mouse.click(commented.x, commented.y);

    await expectSays(commentBox(page), IN_VIEW, null);
    await expect(field(page)).toHaveText(WORDS);
    expect(asked).toHaveLength(1);
  });

  // Its board has changed for real by then, which only its own page can say.
  test("asks for a new pick only in front of the changed page of a first comment left before its id was refused", async ({
    page,
  }) => {
    const asked = await leaveBeforeIdIsRefused(page);
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.rewriteBoardA(),
    );
    await expect(board(page, "A").locator(NAME)).toHaveText("A2");
    await refuseId(page);
    await expectAskedOnB(page, asked, 1);

    await page.getByRole("button", { name: "Previous board" }).click();

    await expectSays(commentBox(page), PAGE_CHANGED, SELECT_AGAIN);

    // Gone again, the box no longer asks for a pick.
    await page.getByRole("button", { name: "Next board" }).click();
    await expectAskedOnB(page, asked, 2);

    await page.getByRole("button", { name: "Previous board" }).click();
    await expectSays(commentBox(page), PAGE_CHANGED, SELECT_AGAIN);
    await pickOnBoard(page, page, "A", "#unmarked");

    await expectSays(commentBox(page), IN_VIEW, null);
    await expect(field(page)).toHaveText(WORDS);
    expect(asked).toHaveLength(2);
  });

  /** Each load of a board's page writes a token of its own into it. */
  function tokenOn(page: Page, title: string): Locator {
    return board(page, title).locator('[data-tid="token"]');
  }

  /** How far the box is from standing under the name on board C. */
  async function offNameOnC(page: Page): Promise<number> {
    const box = await boxOf(commentBox(page));
    const on = await boxOnBoard(page, "C", NAME);
    return Math.max(
      Math.abs(box.x - on.x),
      Math.abs(box.y - (on.y + on.height + GAP)),
    );
  }

  /** The canvas is on the first page, A's: B, on the second, is not drawn. */
  async function expectFirstPage(page: Page): Promise<void> {
    await expect(page.locator('iframe[title="A"]')).toBeVisible();
    await expect(page.locator('iframe[title="B"]')).toBeHidden();
  }

  // Full view turns the canvas to the comment's page too, so that closing it
  // leaves the reader with the comment. That moves no board's frame: a moved one
  // loads again, and cannot.
  test("shows the comment's board again from another page's, pressed after full view has walked both pages, and turns the canvas to its page", async ({
    page,
  }) => {
    await walkBothPagesInFullView(page);
    await commentsToggle(page).first().click();
    await pickOnBoard(page, page, "C", NAME);
    await writeWords(page);
    const loaded = {
      a: await tokenOn(page, "A").innerText(),
      b: await tokenOn(page, "B").innerText(),
      c: await tokenOn(page, "C").innerText(),
    };
    await page.getByRole("button", { name: "Next board" }).click();
    await expect.poll(() => lineSays(commentBox(page))).toEqual(ANOTHER_PAGE);

    await label(page).click();

    await expect(page.getByRole("button", { name: "Choose board" })).toHaveText(
      "C",
    );
    await expect(tokenOn(page, "C")).toHaveText(loaded.c);
    await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);
    await expect.poll(() => offNameOnC(page)).toBeLessThanOrEqual(1);

    await page.getByRole("button", { name: "Back to canvas" }).click();

    await expectFirstPage(page);
    await expect.poll(() => offNameOnC(page)).toBeLessThanOrEqual(1);
    expect(await lineSays(commentBox(page))).toEqual(IN_VIEW);
    await expect(tokenOn(page, "A")).toHaveText(loaded.a);
    await expect(tokenOn(page, "B")).toHaveText(loaded.b);
    await expect(tokenOn(page, "C")).toHaveText(loaded.c);
    await expect(
      page.getByText("Couldn't load this page from its host."),
    ).toHaveCount(0);
  });

  // Every page turned by hand stops play, so what became of the board is looked
  // for on the page full view turned to, where it is kept out of sight.
  test("stops a board playing in place on the page that a press on the line in full view turns the canvas from", async ({
    page,
  }) => {
    await openTwoPagedCanvas(page);
    await openOnSecondPage(page);
    await pickOnBoard(page, page, "B", NAME);
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await writeWords(page);
    await turnTo(page, "Page");
    await page.getByRole("button", { name: "Play A on canvas" }).click();
    await expect(
      page.getByRole("button", { name: "Stop A (Escape)" }),
    ).toHaveCount(1);
    await page.getByRole("button", { name: "Play A fullscreen" }).click();

    await label(page).click();

    await expect(page.getByRole("button", { name: "Choose board" })).toHaveText(
      "B",
    );
    await page.getByRole("button", { name: "Back to canvas" }).click();
    await expect(
      page.getByRole("button", { name: "Pages", exact: true }),
    ).toHaveText("Page 2");
    await expect(
      page.getByRole("button", {
        name: "Play A on canvas",
        includeHidden: true,
      }),
    ).toHaveCount(1);
  });

  test("turns the canvas to a board's page as its saved comment is opened from the list in full view", async ({
    page,
  }) => {
    // Full view is left on board C, over a canvas on the second page.
    await walkBothPagesInFullView(page);
    await showSidebar(page, true);

    // Board A's, on the first page.
    await page
      .getByRole("complementary", { name: "Comments sidebar" })
      .locator('[data-slot="comment-thread-toggle"]')
      .first()
      .click();

    await expect(page.getByRole("button", { name: "Choose board" })).toHaveText(
      "A",
    );
    await page.getByRole("button", { name: "Back to canvas" }).click();
    await expectFirstPage(page);
  });

  test("stands under an element of another page's board, picked in full view", async ({
    page,
  }) => {
    await openTwoPagedCanvas(page);
    await openOnSecondPage(page);
    const shown = page.getByRole("button", { name: "Choose board" });
    await page.getByRole("button", { name: "Play B fullscreen" }).click();
    await page.getByRole("button", { name: "Previous board" }).click();
    await expect(shown).toHaveText("A");
    await commentsToggle(page).first().click();

    await clickName(page, page);

    await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);
    await expect.poll(() => offElement(page, NAME)).toBeLessThanOrEqual(1);
  });

  // The page's outline goes with it, and comes back with it.
  for (const element of [
    { known: "by its id", selector: NAME },
    { known: "with no id", selector: "#unmarked" },
  ])
    test(`says it is on another page of the canvas, and pressed turns back to its element, known ${element.known}, outlined again`, async ({
      page,
    }) => {
      await openCanvas(page, "");
      // From the select tool, so that the pages menu is there.
      await pickOnBoard(page, page, "A", element.selector);
      await page.getByRole("button", { name: "Comment", exact: true }).click();
      await writeWords(page);
      await expectOutlined(page, element.selector);
      const pages = page.getByRole("button", { name: "Pages", exact: true });
      await pages.click();
      await page.getByRole("button", { name: "New page" }).click();
      // The closed menu hands the keyboard to its button from a timer. A press
      // before that could have the button take it back from the box.
      await expect(pages).toBeFocused();
      await expect.poll(() => lineSays(commentBox(page))).toEqual(ANOTHER_PAGE);
      await expect(outline(page)).toHaveCount(0);

      const stop = await recordNotices(page);

      await label(page).click();

      // By the element: the page is drawn anew, with its name elsewhere in it.
      await expect
        .poll(() => offElement(page, element.selector))
        .toBeLessThanOrEqual(1);
      await expectOutlined(page, element.selector);
      expect(await lineSays(commentBox(page))).toEqual(IN_VIEW);
      await expect(field(page)).toBeFocused();
      // A board still loading does not say that it has lost the element.
      expect(
        (await stop()).filter(
          (says) => says !== "" && says !== "On another page",
        ),
      ).toEqual([]);
    });

  /**
   * A comment on board A's name, left for a new page of the canvas and turned
   * back to by its line. The board's page now has no name until the answer is
   * called.
   */
  async function returnBeforeTheNameIsAdded(
    page: Page,
  ): Promise<() => Promise<void>> {
    await openCanvas(page, "");
    // From the select tool, so that the pages menu is there.
    await pickOnBoard(page, page, "A", NAME);
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await writeWords(page);
    const pages = page.getByRole("button", { name: "Pages", exact: true });
    await pages.click();
    await page.getByRole("button", { name: "New page" }).click();
    // The closed menu hands the keyboard to its button from a timer. A press
    // before that could have the button take it back from the box.
    await expect(pages).toBeFocused();
    await expect.poll(() => lineSays(commentBox(page))).toEqual(ANOTHER_PAGE);
    await serveBoardsFromPage(page, NAME_ADDED_LATE);
    await label(page).click();
    // The page has answered that it has no such element.
    await expect.poll(() => lineSays(commentBox(page))).toEqual(NOT_FOUND);
    return () =>
      board(page, "A")
        .locator("body")
        .evaluate(() => (window as LateNameWindow).addName?.());
  }

  test("outlines an element that a script adds after its page, come back, has answered without it", async ({
    page,
  }) => {
    const addName = await returnBeforeTheNameIsAdded(page);

    await addName();

    await expectOutlined(page, NAME);
  });

  // A press on another element of the page asks about the words first. A
  // thread opened by its pin, with comments armed, selects its element with no
  // such press.
  test("leaves the outline on another comment's element, shown by its pin, when a script then adds this comment's element", async ({
    page,
  }) => {
    const addName = await returnBeforeTheNameIsAdded(page);
    await commentsToggle(page).click();
    await page.getByRole("button", { name: /^Open comment 2/ }).click();
    await expectOutlinedOn(page, "B", NAME);

    await addName();

    // The app has seen the name again, on board A beside the pane, and could
    // have taken the outline there.
    await expectPointing(commentBox(page), -90);
    await expectOutlinedOn(page, "B", NAME);
  });

  // An outline under a board being tried out is not drawn, and would take the
  // Escape that stops it.
  test("leaves Escape to stop a board being tried out after a press there had a script add the comment's element", async ({
    page,
  }) => {
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      void dialog.dismiss();
    });
    await returnBeforeTheNameIsAdded(page);
    await page.getByRole("button", { name: "Play A on canvas" }).click();
    const stop = page.getByRole("button", { name: "Stop A (Escape)" });
    await expect(stop).toHaveCount(1);
    const inBoard = await pointOnBoard(page, "A", "#unmarked");
    await page.mouse.click(inBoard.x, inBoard.y);
    await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);

    await page.keyboard.press("Escape");

    await expect(stop).toHaveCount(0);
    await expect(field(page)).toHaveText(WORDS);
    expect(asked).toEqual([]);
  });

  // What the opened thread's page is still to select is not for the comment's
  // outline, back with its board, to take.
  test("outlines the element of a thread pressed in comment mode from another page of the canvas, and brings it into view, described after the commented board is back", async ({
    page,
  }) => {
    await installAnswerHold(page);
    await serveBoardsFromPage(page, NAME_BELOW_THE_FOLD);
    await loadCanvas(page, "");
    await showSidebar(page, true);
    await pickOnBoard(page, page, "A", TOKEN);
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await writeWords(page);
    const pages = page.getByRole("button", { name: "Pages", exact: true });
    await pages.click();
    await page.getByRole("button", { name: "New page" }).click();
    // The closed menu hands the keyboard to its button from a timer. A press
    // before that could have the button take it back from the sidebar.
    await expect(pages).toBeFocused();
    await expect.poll(() => lineSays(commentBox(page))).toEqual(ANOTHER_PAGE);
    await commentsToggle(page).click();
    await holdBoardAnswers(page, "element", "B");

    await page
      .getByRole("complementary", { name: "Comments sidebar" })
      .getByRole("button", { name: /^Pin 2, / })
      .click();
    await waitForHeldAnswer(page);
    // Board A has answered, and its element is off the pane to the left.
    await expectPointing(commentBox(page), -90);
    await releaseAnswers(page);

    await expectOutlinedOn(page, "B", NAME);
    await expect
      .poll(() =>
        board(page, "B")
          .locator(NAME)
          .evaluate((name) => {
            const { top, bottom } = name.getBoundingClientRect();
            return top >= 0 && bottom <= innerHeight;
          }),
      )
      .toBe(true);
  });

  test("is beside its element where the page has it now, reopened by Edit after a scroll", async ({
    page,
  }) => {
    await openCanvas(page, "?savesInBackground");
    await showSidebar(page, true);
    const sidebar = page.getByRole("complementary", {
      name: "Comments sidebar",
    });
    await expect(sidebar).toBeVisible();
    await commentsToggle(page).click();
    await clickName(page, page);
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.refuseNextCreate(),
    );
    await commentBox(page)
      .getByRole("button", { name: "Comment", exact: true })
      .click();
    // The box closes at the press, and the refused comment waits in its card.
    await expect(commentBox(page)).toHaveCount(0);
    const edit = sidebar.getByRole("button", { name: "Edit" });
    await expect(edit).toBeVisible();
    const pressed = await boxOnBoard(page, "A", NAME);
    await scrollBoardA(page, 60);

    await edit.click();

    await expect(field(page)).toHaveText(WORDS);
    await expect.poll(() => offElement(page, NAME)).toBeLessThanOrEqual(1);
    expect((await boxOnBoard(page, "A", NAME)).y).toBeLessThan(pressed.y - 20);
    expect(await lineSays(commentBox(page))).toEqual(IN_VIEW);
  });

  // The mark, the arrow and a notice's words take room that is there anyway.
  test("starts its text at the same place, at the same size, in view and in every notice", async ({
    page,
  }) => {
    await openCanvas(page, "");
    // From the select tool, so that the pages menu is there.
    // An element with no id, which a page written anew loses track of.
    await pickOnBoard(page, page, "A", "#unmarked");
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await writeWords(page);
    /** Where the line's text starts in it, and the size the line is. */
    const shape = async (): Promise<readonly number[]> => {
      const line = await boxOf(label(page));
      const text = await boxOf(
        label(page).locator("span").filter({ visible: true }).first(),
      );
      return [text.x - line.x, line.width, line.height];
    };
    const inView = await shape();

    const putBack = await takeOut(page, "#unmarked");
    await expect.poll(() => lineSays(commentBox(page))).toEqual(NOT_FOUND);
    expect(await shape()).toEqual(inView);
    await putBack();
    await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);

    await page.mouse.move(700, 600);
    await pan(page, page, -900, 0);
    await expectPointing(commentBox(page), -90);
    expect(await shape()).toEqual(inView);
    await label(page).click();
    await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);

    const pages = page.getByRole("button", { name: "Pages", exact: true });
    await pages.click();
    await page.getByRole("button", { name: "New page" }).click();
    await expect(pages).toBeFocused();
    await expect.poll(() => lineSays(commentBox(page))).toEqual(ANOTHER_PAGE);
    expect(await shape()).toEqual(inView);
    await label(page).click();
    await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);

    await page.getByRole("button", { name: "Play B fullscreen" }).click();
    await expect.poll(() => lineSays(commentBox(page))).toEqual(NOT_SHOWN);
    expect(await shape()).toEqual(inView);
    await label(page).click();
    await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);

    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.rewriteBoardA(),
    );
    await expect.poll(() => lineSays(commentBox(page))).toEqual(PAGE_CHANGED);
    expect(await shape()).toEqual(inView);
  });

  test("says a pin under the canvas's top bar is out of view, and pressed brings it out", async ({
    page,
  }) => {
    await openCanvas(page, "");
    await commentsToggle(page).click();
    await page.mouse.click(700, 700);
    await writeWords(page);
    await page.mouse.move(1200, 500);

    // The pin is left 20px under the top of the pane, where the view bar is.
    await pan(page, page, 0, -680);

    expect(await barsEnd(page)).toBeGreaterThan(20);
    await expectPointing(commentBox(page), -60);

    await label(page).click();

    await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);
    // The box is under its pin again, and the pin below the bars.
    expect((await boxOf(commentBox(page))).y - GAP).toBeGreaterThan(
      await barsEnd(page),
    );
    await expect(field(page)).toBeFocused();
  });

  test("is pressed by Space, which does not pan the canvas", async ({
    page,
  }) => {
    await openCanvas(page, "");
    // From the select tool, in an editable canvas, where Space pans.
    await pickOnBoard(page, page, "A", NAME);
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await writeWords(page);
    const place = await boardPlace(page, await underOutline(page));
    await page.mouse.move(700, 600);
    await pan(page, page, -900, 0);
    await expectPointing(commentBox(page), -90);
    await label(page).focus();

    await page.keyboard.press("Space");

    await expectUnder(page, place);
    expect(await lineSays(commentBox(page))).toEqual(IN_VIEW);
    await expect(field(page)).toBeFocused();
  });
});

// A press inside a board being tried out is its page's own. The app is told of
// it without its button, so it asks nothing of any.
for (const press of [
  { button: "middle", opensPopup: false },
  { button: "right", opensPopup: false },
  { button: "left", opensPopup: true },
] as const)
  test(`keeps a comment's words, asking nothing, through a ${press.button} press inside a board being played`, async ({
    page,
  }) => {
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      void dialog.dismiss();
    });
    await openCanvas(page, "");
    await page.getByRole("button", { name: "Play A on canvas" }).click();
    // From the select tool, so that A goes on playing.
    await pickOnBoard(page, page, "B", NAME);
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await writeWords(page);
    const at = await pointOnBoard(page, "A", '[data-tid="open-popup"]');

    await page.mouse.click(at.x, at.y, { button: press.button });

    // The press has reached A's page, and the keyboard with it, by which the
    // app has been told of it.
    await expect(page.locator('iframe[title="A"]')).toBeFocused();
    await expect(board(page, "A").locator('[data-tid="popup"]')).toBeVisible({
      visible: press.opensPopup,
    });
    await expect(field(page)).toHaveText(WORDS);
    expect(asked).toEqual([]);
  });

test.describe("a comment on what can no longer be found", () => {
  /** The box says `says`, and keeps its place, its words and the keyboard. */
  async function expectKept(
    page: Page,
    at: Box,
    says: LineSays,
  ): Promise<void> {
    await expect.poll(() => lineSays(commentBox(page))).toEqual(says);
    const now = await boxOf(commentBox(page));
    expect([now.x, now.y]).toEqual([at.x, at.y]);
    await expect(field(page)).toHaveText(WORDS);
    await expect(field(page)).toBeFocused();
  }

  /** The line is quiet, and the box is under the element it is on again. */
  async function expectFound(page: Page, selector: string): Promise<void> {
    await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);
    await expect.poll(() => offElement(page, selector)).toBeLessThanOrEqual(1);
  }

  for (const undrawn of [
    { as: "visibility: hidden", style: { visibility: "hidden" } },
    // Not drawn, and still outlined: a person can pick one in Edit.
    { as: "opacity: 0", style: { opacity: "0" }, outlined: true },
    // With no box of its own, in a parent that is on show.
    {
      as: "display: contents and visibility: hidden",
      style: { display: "contents", visibility: "hidden" },
    },
    { as: "display: none", style: { display: "none" } },
    { as: "transform: scale(0)", style: { transform: "scale(0)" } },
    {
      as: "display: contents with nothing in it",
      style: { display: "contents" },
      emptied: true,
    },
  ])
    test(`says out of view, with no arrow, of an element that becomes ${undrawn.as}, its box where it was`, async ({
      page,
    }) => {
      await commentOnName(page, "");
      const before = await boxOf(commentBox(page));
      const name = board(page, "A").locator(NAME);

      await name.evaluate((element: HTMLElement, change) => {
        Object.assign(element.style, change.style);
        if ("emptied" in change) element.textContent = "";
      }, undrawn);
      await expectKept(page, before, NOT_SHOWN);
      if ("outlined" in undrawn) {
        // Moved, so that the outline found on it was measured as it is now.
        await shiftName(page, 40);
        await expectOutlined(page, NAME);
      }

      await name.evaluate((element) => {
        element.removeAttribute("style");
        element.textContent = "A";
      });
      await expectFound(page, NAME);
    });

  test("stands under what an element of no size holds, and says nothing", async ({
    page,
  }) => {
    await openCanvas(page, "");
    const holder = board(page, "A").locator("#unmarked");
    // The page's own element, of no size, holding what a script built outside
    // it.
    await holder.evaluate((element: HTMLElement) => {
      Object.assign(element.style, { width: "0", height: "0", padding: "0" });
      const built = document.createElement("span");
      built.textContent = "Built";
      built.style.cssText = "position:absolute;top:0;right:0";
      element.replaceChildren(built);
    });
    await commentsToggle(page).click();
    await pickOnBoard(page, page, "A", "#unmarked > span");
    await writeWords(page);
    const before = await boxOf(commentBox(page));

    await holder.evaluate((element: HTMLElement) => {
      element.style.top = "60px";
    });

    // The box follows, so its page has answered for where the element is now.
    await expect
      .poll(async () => (await boxOf(commentBox(page))).y)
      .not.toBe(before.y);
    await expect
      .poll(() => offElement(page, "#unmarked > span"))
      .toBeLessThanOrEqual(1);
    expect(await lineSays(commentBox(page))).toEqual(IN_VIEW);
  });

  test("says out of view, with no arrow, of a board whose reload failed, until Retry loads it", async ({
    page,
  }) => {
    await commentOnName(page, "");
    const before = await boxOf(commentBox(page));
    const boardA = { breaks: true };
    // Written anew, the board throws as it loads and draws nothing, which is
    // how the app knows a load that failed.
    await page.route(
      /\.traycer-artifact\.invalid\/.*boards\/a\.html/,
      async (route) => {
        const served = await page.evaluate(
          (url) => (window as ProbeWindow).__playProbe?.serve(url),
          route.request().url(),
        );
        if (!boardA.breaks || served === undefined) {
          await route.fallback();
          return;
        }
        await route.fulfill({
          status: served.status,
          contentType: served.mediaType,
          body: Buffer.concat([
            Buffer.from(served.base64, "base64"),
            Buffer.from(
              "<style>body{display:none}</style><script>throw new Error('broken')</script>",
            ),
          ]),
        });
      },
    );
    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.rewriteBoardA(),
    );
    const retry = page.getByRole("button", { name: "Retry" });
    await expect(retry).toBeVisible();

    await expectKept(page, before, NOT_SHOWN);

    boardA.breaks = false;
    // The box, held where it was, lies over the button: the reader moves the
    // board out from under it.
    await page.mouse.move(1200, 500);
    await pan(page, page, 0, 240);
    await expectKept(page, before, NOT_SHOWN);
    await retry.click();
    await expect(board(page, "A").locator(NAME)).toHaveText("A2");
    await expectFound(page, NAME);
  });

  test("says so of a deleted drawing, its box where it was, until the drawing is back", async ({
    page,
  }) => {
    await openCanvas(page, "");
    const draw = (): Promise<void> =>
      page.evaluate(
        (note) => (window as ProbeWindow).__playProbe?.addNote("sticky", note),
        STICKY,
      );
    await draw();
    await commentsToggle(page).click();
    const sticky = page.locator(STICKY_NODE);
    const note = await boxOf(sticky);
    await page.mouse.click(note.x + 20, note.y + 30);
    await writeWords(page);
    const before = await boxOf(commentBox(page));
    const offNote = [before.x - note.x, before.y - note.y];

    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.removeNote("sticky"),
    );

    await expect(sticky).toHaveCount(0);
    await expectKept(page, before, NOT_FOUND);
    await page.mouse.move(1200, 500);
    await pan(page, page, 60, 40);
    await expectKept(page, before, NOT_FOUND);

    await draw();

    await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);
    await expect
      .poll(async () => {
        const box = await boxOf(commentBox(page));
        const on = await boxOf(sticky);
        return Math.hypot(box.x - on.x - offNote[0], box.y - on.y - offNote[1]);
      })
      .toBeLessThanOrEqual(1);
  });

  // Nothing is drawn of a board without its file, though the layout keeps it.
  test("says so of a board whose file is gone, its box where it was, also after a pan", async ({
    page,
  }) => {
    await commentOnName(page, "");
    const before = await boxOf(commentBox(page));

    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.removeBoardAFile(),
    );

    await expect(page.locator(BOARD_A_FRAME)).toHaveCount(0);
    await expectKept(page, before, NOT_FOUND);
    // By board B, the one that is left.
    const other = page.locator('iframe[title="B"]');
    const from = await boxOf(other);
    await page.mouse.move(1200, 500);
    await wheelsDelivered(page, [{ deltaX: -60, deltaY: -40 }], 1);
    await expect
      .poll(async () => (await boxOf(other)).x - from.x)
      .toBeCloseTo(60, 0);
    await expectKept(page, before, NOT_FOUND);
  });

  test("says so of an element taken out of its board, until it is put back", async ({
    page,
  }) => {
    await commentOnName(page, "");
    const before = await boxOf(commentBox(page));

    const putBack = await takeOut(page, NAME);

    await expectKept(page, before, NOT_FOUND);
    // What is gone has a mark of its own.
    await expect(label(page).locator(".lucide-search-x")).toBeVisible();

    await putBack();

    await expectFound(page, NAME);
  });

  // As after a save the page refused: what is picked next takes the words.
  for (const next of [
    { pick: "that element", selector: "#unmarked" },
    { pick: "another element", selector: '[data-tid="token"]' },
  ])
    test(`says its page changed of an element with no id, and takes the words to ${next.pick}, picked then, with no question`, async ({
      page,
    }) => {
      const asked: string[] = [];
      page.on("dialog", (dialog) => {
        asked.push(dialog.message());
        void dialog.dismiss();
      });
      await openCanvas(page, "");
      await commentsToggle(page).click();
      await pickOnBoard(page, page, "A", "#unmarked");
      await writeWords(page);
      const before = await boxOf(commentBox(page));
      await page.evaluate(() =>
        (window as ProbeWindow).__playProbe?.rewriteBoardA(),
      );
      await expect(board(page, "A").locator(NAME)).toHaveText("A2");
      await expectKept(page, before, PAGE_CHANGED);
      await expectSays(commentBox(page), PAGE_CHANGED, null);

      await pickOnBoard(page, page, "A", next.selector);

      await expectFound(page, next.selector);
      await expect(field(page)).toHaveText(WORDS);
      expect(asked).toEqual([]);
    });

  // The name is the last the line had: the layout has none for it any more.
  test("keeps the name of a board that is gone with its entry", async ({
    page,
  }) => {
    await commentOnName(page, "?teammate");
    await expect(label(page)).toContainText("· A");

    await page.evaluate(() => {
      const probe = (window as ProbeWindow).__playProbe;
      probe?.removeBoardAFile();
      probe?.removeBoardAEntry();
    });

    await expect(page.locator(BOARD_A_FRAME)).toHaveCount(0);
    await expect.poll(() => lineSays(commentBox(page))).toEqual(NOT_FOUND);
    await expect(label(page)).toContainText("· A");
    await expect(label(page)).not.toContainText("boards/a.html");
  });

  test("finds an element with an id in a board written anew, outlines it, and never says it cannot", async ({
    page,
  }) => {
    await commentOnName(page, "");
    const stop = await recordNotices(page);

    await page.evaluate(() =>
      (window as ProbeWindow).__playProbe?.rewriteBoardA(),
    );

    await expect(board(page, "A").locator(NAME)).toHaveText("A2");
    await expectFound(page, NAME);
    await expectOutlined(page, NAME);
    const frames = await stop();
    expect(frames.length).toBeGreaterThan(2);
    expect(frames.filter((says) => says !== "")).toEqual([]);
  });

  // A query to a page waits 5 s, and no answer says nothing of the element.
  test("leaves line and box as they are while the page answers nothing", async ({
    page,
  }) => {
    type Holding = typeof window & {
      holding: { asks: number; on: boolean };
    };
    // Ahead of every page's own listener, so that an ask can be kept from it.
    await page.addInitScript(() => {
      const holding = { asks: 0, on: false };
      Object.assign(window, { holding });
      window.addEventListener(
        "message",
        (event: MessageEvent<{ readonly method?: string } | null>) => {
          if (
            !holding.on ||
            event.data?.method !== "traycer/canvas/element-box"
          )
            return;
          holding.asks += 1;
          event.stopImmediatePropagation();
        },
      );
    });
    await commentOnName(page, "");
    const rest = await boxOf(commentBox(page));
    const notices = await recordNotices(page);
    const places = await recordFrames(page, BOARD_A_FRAME);
    // The timers set from here on are the test's to move on.
    await page.clock.install();
    const root = board(page, "A").locator("html");
    const asks = (): Promise<number> =>
      root.evaluate(() => (window as Holding).holding.asks);
    await root.evaluate(() => {
      (window as Holding).holding.on = true;
    });
    // The box, the outline and the name's pin each have an ask out, and ask no
    // more until it is answered or given up on. A slow machine may have seen
    // some given up on already.
    await expect.poll(asks).toBeGreaterThanOrEqual(3);
    const waiting = await asks();
    await page.clock.fastForward(5_000);
    // Each asks again, so each has heard "no answer".
    await expect.poll(asks).toBeGreaterThanOrEqual(waiting + 3);

    await shiftName(page, 40);
    await root.evaluate(() => {
      (window as Holding).holding.on = false;
    });
    await page.clock.fastForward(5_000);

    // Answered again: the box is where the element has moved to.
    await expect
      .poll(async () => (await boxOf(commentBox(page))).y)
      .not.toBe(rest.y);
    await expect.poll(() => offElement(page, NAME)).toBeLessThanOrEqual(1);
    const moved = await boxOf(commentBox(page));
    const said = await notices();
    const frames = await places();
    expect(said.length).toBeGreaterThan(2);
    expect(said.filter((says) => says !== "")).toEqual([]);
    expect(
      frames.filter(({ box }) =>
        [rest, moved].every((at) => box.x !== at.x || box.y !== at.y),
      ),
    ).toEqual([]);
  });

  // Out of sight a page draws nothing, which says nothing of what is on it.
  test("never says so of a view hidden for a while and shown again", async ({
    page,
  }) => {
    await commentOnName(page, "");
    const looks = await countLooks(page);
    const stop = await recordNotices(page);
    const view = page.locator("[data-canvas-surface]").locator("..");

    await view.evaluate((element) => {
      element.style.display = "none";
    });
    // Several of the looks the box takes at its page, which nothing can draw.
    const hidden = await looks();
    await expect.poll(looks).toBeGreaterThanOrEqual(hidden + 4);
    await view.evaluate((element) => {
      element.style.display = "";
    });
    await shiftName(page, 40);
    await expectFound(page, NAME);

    const frames = await stop();
    expect(frames.length).toBeGreaterThan(2);
    expect(frames.filter((says) => says !== "")).toEqual([]);
    await expectFound(page, NAME);
  });
});

test.describe("the box while the view moves under it", () => {
  test("takes every letter typed while the canvas pans", async ({ page }) => {
    await commentOnName(page, "");
    await page.mouse.move(1200, 600);
    const more = " and more words while the canvas moves";
    const typing = { done: false };
    const typed = page.keyboard.type(more, { delay: 20 }).then(() => {
      typing.done = true;
    });
    const seenAt = new Set<number>();

    for (let step = 0; !typing.done; step += 1) {
      const way = step % 10 < 5 ? 1 : -1;
      await page.mouse.wheel(40 * way, 30 * way);
      seenAt.add((await boxOf(commentBox(page))).x);
    }
    await typed;

    expect(seenAt.size).toBeGreaterThan(3);
    await expect(field(page)).toHaveText(`${WORDS}${more}`);
    await expect(field(page)).toBeFocused();
  });

  test("passes a wheel turned over it on to the canvas, to pan and to zoom", async ({
    page,
  }) => {
    await commentOnName(page, "");
    const place = await boardPlace(page, await underOutline(page));
    const box = await boxOf(commentBox(page));
    await page.mouse.move(box.x + 100, box.y + 60);
    const before = await placeNow(page, place);

    await wheelsDelivered(page, [{ deltaX: 0, deltaY: 40 }], 0);

    await expect
      .poll(async () => (await placeNow(page, place)).y)
      .toBeCloseTo(before.y - 40, 0);
    const board = await boxOf(page.locator(BOARD_A_FRAME));

    await zoomIn(page);

    await expect
      .poll(async () => (await boxOf(page.locator(BOARD_A_FRAME))).width)
      .toBeGreaterThan(board.width);
    await expectUnder(page, place);
  });

  test("keeps a wheel that scrolls its own long text", async ({ page }) => {
    await commentOnName(page, "");
    // Past the 40% of the window the field may take.
    for (let line = 0; line < 20; line += 1) {
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.type("line");
    }
    const place = await boardPlace(page, await underOutline(page));
    // The field, or what holds it, that the words scroll in.
    const scrolled = (): Promise<number> =>
      field(page).evaluate((editor) => {
        let node: Element | null = editor;
        while (node !== null && node.scrollHeight <= node.clientHeight)
          node = node.parentElement;
        return node?.scrollTop ?? Number.NaN;
      });
    const atEnd = await scrolled();
    expect(atEnd).toBeGreaterThan(0);
    const before = await placeNow(page, place);
    const words = await boxOf(field(page));
    await page.mouse.move(words.x + 100, words.y + 30);

    await wheelsDelivered(page, [{ deltaX: 0, deltaY: -40 }], 0);

    await expect.poll(scrolled).toBeLessThan(atEnd);
    await nextFrames(page, 3);
    expect(await placeNow(page, place)).toEqual(before);
  });

  test("goes along as a board in full view is scrolled", async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 500 });
    await openCanvas(page, "");
    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await page.getByRole("button", { name: "Fill width" }).click();
    await commentsToggle(page).first().click();
    // A wheel sent before then goes to the page too. The name starts out below
    // the pane, so by the element at its top.
    await hoverUntilOutlined(page, page, () =>
      boxOnBoard(page, "A", "#unmarked"),
    );
    await page.mouse.move(1300, 300);
    await wheelsDelivered(page, [{ deltaX: 0, deltaY: 200 }], 0);
    await expect
      .poll(async () => (await pointOnBoard(page, "A", '[data-tid="name"]')).y)
      .toBeLessThan(300);
    await clickName(page, page);
    const place = await boardPlace(page, await underOutline(page));
    await expectUnder(page, place);
    const before = await placeNow(page, place);
    await page.mouse.move(1300, 450);

    await wheelsDelivered(page, [{ deltaX: 0, deltaY: 100 }], 0);

    await expect
      .poll(async () => (await placeNow(page, place)).y)
      .toBeCloseTo(before.y - 100, 0);
    await expectUnder(page, place);
  });

  test("scrolls a board in full view by a wheel turned over it in lines and in pages", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1400, height: 400 });
    await openCanvas(page, "");
    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await page.getByRole("button", { name: "Fill width" }).click();
    await commentsToggle(page).first().click();
    await pickOnBoard(page, page, "A", "#unmarked");
    await writeWords(page);
    const shown = page.locator(BOARD_A_FRAME);
    /** How tall the pane is that the board scrolls in. */
    const pane = await shown.evaluate((frame) => {
      let around = frame.parentElement;
      while (around !== null && getComputedStyle(around).overflowY !== "auto")
        around = around.parentElement;
      return around === null ? 0 : around.clientHeight;
    });
    expect(pane).toBeGreaterThan(200);
    /** A wheel no mouse here can turn, sent to the box. */
    const turn = (deltaMode: number, deltaY: number): Promise<boolean> =>
      commentBox(page).evaluate(
        (box, wheel) =>
          box.dispatchEvent(
            new WheelEvent("wheel", {
              ...wheel,
              bubbles: true,
              cancelable: true,
            }),
          ),
        { deltaMode, deltaY },
      );
    let top = (await boxOf(shown)).y;

    // Three lines, forty pixels, and one pane of page.
    for (const [mode, delta, moved] of [
      [1, 3, 48],
      [0, 40, 40],
      [2, 1, pane],
    ]) {
      await turn(mode, delta);
      await expect
        .poll(async () => top - (await boxOf(shown)).y)
        .toBeCloseTo(moved, 0);
      top = (await boxOf(shown)).y;
    }
  });

  test("stands under its element when full view is expanded over the window, and when that closes", async ({
    page,
  }) => {
    await commentOnName(page, "");
    const place = await boardPlace(page, await underOutline(page));
    const close = page.getByRole("button", { name: "Close", exact: true });
    await page.getByRole("button", { name: "Play A fullscreen" }).click();
    await expectUnder(page, place);

    await page.getByRole("button", { name: "Expand", exact: true }).click();

    await expect(close).toBeVisible();
    await expectUnder(page, place);

    await close.click();

    await expect(close).toHaveCount(0);
    await expectUnder(page, place);
  });

  test("takes the @ list along", async ({ page }) => {
    await commentOnName(page, "");
    await page.keyboard.type(" @");
    const list = page.locator('[data-slot="mention-suggestion"]');
    await expect(list).toBeVisible();
    const apart = async (): Promise<Point> => {
      const at = await boxOf(list);
      const box = await boxOf(commentBox(page));
      return { x: at.x - box.x, y: at.y - box.y };
    };
    const beside = await apart();
    const before = await boxOf(commentBox(page));
    await page.mouse.move(1200, 600);

    await pan(page, page, -60, -40);

    expect((await boxOf(commentBox(page))).x).toBeCloseTo(before.x - 60, 0);
    await expect.poll(apart).toEqual(beside);
  });
});

// The box and what it is beside, read together in every frame the browser
// draws: a box placed a frame late is off by one step of the move.
test.describe("the box in every frame of a move", () => {
  /** How far the box is from its place beside `on`, at its furthest. */
  function furthest(frames: readonly Frame[], place: BoardPlace): number {
    return Math.max(
      ...frames.map(({ box, on }) => {
        const at = placeOn(on, place);
        return Math.hypot(box.x - at.x, box.y - (at.y + GAP));
      }),
    );
  }

  /** The box stands on whole device pixels: half a pixel each way at most. */
  const ROUNDED = Math.hypot(0.5, 0.5) + 0.01;

  test("takes each step of a pan with the board", async ({ page }) => {
    await commentOnName(page, "");
    await page.mouse.move(1200, 600);
    const from = await boxOf(page.locator(BOARD_A_FRAME));
    const stop = await recordFrames(page, BOARD_A_FRAME);

    await wheelsDelivered(
      page,
      Array.from({ length: 30 }, () => ({ deltaX: -7, deltaY: -5 })),
      1,
    );
    await boardArrives(page, from, 210, 150);
    await nextFrames(page, 3);

    const frames = await stop();
    const steps = frames.slice(1).map((frame, index) => ({
      board: {
        x: frame.on.x - frames[index].on.x,
        y: frame.on.y - frames[index].on.y,
      },
      box: {
        x: frame.box.x - frames[index].box.x,
        y: frame.box.y - frames[index].box.y,
      },
    }));
    // Several steps to compare: a slow machine draws many wheels in one frame.
    expect(steps.filter((step) => step.board.x !== 0).length).toBeGreaterThan(
      2,
    );
    // Whole pixels of wheel move the board by whole pixels, so the box's
    // rounding takes nothing from a step: each is the board's own.
    expect(
      steps.filter(
        (step) =>
          Math.abs(step.box.x - step.board.x) > 0.01 ||
          Math.abs(step.box.y - step.board.y) > 0.01,
      ),
    ).toEqual([]);
  });

  test("stays with the board through a ctrl + wheel zoom", async ({ page }) => {
    await commentOnName(page, "");
    const at = await underOutline(page);
    const place = await boardPlace(page, at);
    await page.mouse.move(at.x - 100, at.y + 150);
    const stop = await recordFrames(page, BOARD_A_FRAME);

    await page.keyboard.down("Control");
    await wheelsDelivered(
      page,
      Array.from({ length: 20 }, () => ({ deltaX: 0, deltaY: -10 })),
      1,
    );
    await page.keyboard.up("Control");
    // Past the hand over from the stretched picture to the drawn zoom.
    await waitForSettle(page);
    await nextFrames(page, 2);

    const frames = await stop();
    const first = placeOn(frames[0].on, place);
    const last = placeOn(frames[frames.length - 1].on, place);
    expect(Math.hypot(last.x - first.x, last.y - first.y)).toBeGreaterThan(50);
    expect(furthest(frames, place)).toBeLessThanOrEqual(ROUNDED);
  });

  for (const dragged of [
    {
      what: "a drawn item",
      comment: async (page: Page): Promise<Point> => {
        await page.evaluate(
          (note) =>
            (window as ProbeWindow).__playProbe?.addNote("sticky", note),
          STICKY,
        );
        await commentsToggle(page).click();
        const on = await boxOf(page.locator(STICKY_NODE));
        const at = { x: on.x + 40, y: on.y + 30 };
        await page.mouse.click(at.x, at.y);
        await writeWords(page);
        return at;
      },
      beside: STICKY_NODE,
      item: { kind: "note", id: "sticky", x: STICKY.x, y: STICKY.y },
    },
    {
      what: "a board",
      comment: async (page: Page): Promise<Point> => {
        await commentsToggle(page).click();
        await clickName(page, page);
        return underOutline(page);
      },
      beside: BOARD_A_FRAME,
      item: { kind: "board", id: "boards/a.html", x: 0, y: 0 },
    },
  ] as const)
    test(`stays with ${dragged.what} while a teammate drags it`, async ({
      page,
    }) => {
      await openCanvas(page, "?teammate");
      const at = await dragged.comment(page);
      const on = await boxOf(page.locator(dragged.beside));
      const place = {
        across: (at.x - on.x) / on.width,
        down: (at.y - on.y) / on.width,
      };
      const stop = await recordFrames(page, dragged.beside);

      await page.evaluate(async (item) => {
        for (let step = 1; step <= 20; step += 1) {
          (window as ProbeWindow).__playProbe?.dragAsTeammate([
            { ...item, x: item.x + step * 13, y: item.y + step * 7 },
          ]);
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
      }, dragged.item);
      await expect
        .poll(async () => (await boxOf(page.locator(dragged.beside))).x - on.x)
        .toBeGreaterThan(100);
      await nextFrames(page, 3);

      const frames = await stop();
      const moved = frames[frames.length - 1].on.x - frames[0].on.x;
      expect(moved).toBeGreaterThan(100);
      expect(furthest(frames, place)).toBeLessThanOrEqual(ROUNDED);
    });
});

// The box keeps inside its pane, and beside its element, through a change of
// the layout around the canvas, and does so in the frame that draws the change.
test.describe("the box through a change of layout", () => {
  const NODE_B = '.react-flow__node[data-id="board:boards/b.html"]';
  const PANE = "[data-canvas-surface]";

  interface Painted {
    readonly box: Box;
    readonly pane: Box;
    readonly on: Box;
  }
  interface PaintedWindow extends Window {
    __readPainted?: () => Painted;
    __stopPainted?: () => readonly Painted[];
    __paintedSoFar?: () => number;
  }

  /**
   * Records every painted frame until the answer is called. A frame callback
   * runs before the observer that places the box in that frame, so a frame is
   * read by a message posted from the callback, which runs once it is painted.
   * A task can still run in between and lay the pane out anew; what is read
   * then was never painted, and is left to the next frame.
   */
  async function recordPainted(
    page: Page,
  ): Promise<() => Promise<readonly Painted[]>> {
    await page.evaluate(() => {
      const frames: Painted[] = [];
      let stopped = false;
      let paneBefore = "";
      const channel = new MessageChannel();
      const read = (window as PaintedWindow).__readPainted;
      if (read === undefined) throw new Error("nothing reads a frame");
      const frame = (): void => {
        paneBefore = JSON.stringify(read().pane);
        channel.port2.postMessage(null);
      };
      channel.port1.onmessage = () => {
        const now = read();
        if (JSON.stringify(now.pane) === paneBefore) frames.push(now);
        if (!stopped) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      (window as PaintedWindow).__stopPainted = () => {
        stopped = true;
        return frames;
      };
      (window as PaintedWindow).__paintedSoFar = () => frames.length;
    });
    // Frames from before the change, so that the recording holds both sides.
    await page.waitForFunction(
      () => ((window as PaintedWindow).__paintedSoFar?.() ?? 0) >= 2,
    );
    return () =>
      page.evaluate(() => (window as PaintedWindow).__stopPainted?.() ?? []);
  }

  async function readNow(page: Page): Promise<Painted> {
    const now = await page.evaluate(() =>
      (window as PaintedWindow).__readPainted?.(),
    );
    if (now === undefined) throw new Error("nothing reads a frame");
    return now;
  }

  /** `wanted`, or 8px inside the end of the stretch it has left. */
  function held(wanted: number, start: number, end: number): number {
    return Math.max(start + GAP, Math.min(wanted, end - GAP));
  }

  /** How far a frame has the box from where it stands in that pane. */
  function amiss({ box, pane, on }: Painted, place: BoardPlace): number {
    const at = placeOn(on, place);
    const right = pane.x + pane.width;
    const bottom = pane.y + pane.height;
    return Math.max(
      Math.abs(box.x - held(at.x, pane.x, right - box.width)),
      Math.abs(box.y - held(at.y + GAP, pane.y, bottom - box.height)),
      box.x + box.width - (right - GAP),
      box.y + box.height - (bottom - GAP),
    );
  }

  async function expectHeld(page: Page, place: BoardPlace): Promise<void> {
    await expect
      .poll(async () => amiss(await readNow(page), place))
      .toBeLessThanOrEqual(1);
  }

  /** A comment on board B's name, in the right half of the only pane. */
  async function commentOnBoardB(page: Page): Promise<BoardPlace> {
    await openCanvas(page, "?inPane");
    await page.evaluate(
      ([boxSelector, paneSelector, onSelector]) => {
        const rect = (selector: string): Box => {
          const found = document.querySelector(selector);
          if (found === null) throw new Error(`nothing at ${selector}`);
          const { x, y, width, height } = found.getBoundingClientRect();
          return { x, y, width, height };
        };
        (window as PaintedWindow).__readPainted = () => ({
          box: rect(boxSelector),
          pane: rect(paneSelector),
          on: rect(onSelector),
        });
      },
      [BOX, PANE, NODE_B] as const,
    );
    await commentsToggle(page).click();
    await pickOnBoard(page, page, "B", '[data-tid="name"]');
    await writeWords(page);
    return placeWithin(
      await boxOf(page.locator(NODE_B)),
      await underOutline(page),
    );
  }

  /** Splits the canvas's pane, and answers how to close the new one. */
  async function splitPane(page: Page): Promise<() => Promise<void>> {
    const added = await page.evaluate(
      () => (window as ProbeWindow).__playProbe?.splitCanvasPane() ?? null,
    );
    if (added === null) throw new Error("the split added no pane");
    const divider = page.getByRole("slider", { name: "Resize pane" });
    await expect(divider).toBeVisible();
    return async () => {
      await page.evaluate(
        (paneId) =>
          (window as ProbeWindow).__playProbe?.closeCanvasPane(paneId),
        added,
      );
      await expect(divider).toHaveCount(0);
    };
  }

  async function dragDivider(page: Page, by: number): Promise<void> {
    const divider = await boxOf(
      page.getByRole("slider", { name: "Resize pane" }),
    );
    const x = divider.x + divider.width / 2;
    await page.mouse.move(x, 800);
    await page.mouse.down();
    await page.mouse.move(x + by, 800, { steps: 15 });
    await page.mouse.up();
  }

  for (const layout of [
    {
      change: "its pane is split, and the new pane closes",
      before: (): Promise<void> => Promise.resolve(),
      make: splitPane,
    },
    {
      change: "the divider beside its pane is dragged, and dragged back",
      before: async (page: Page): Promise<void> => {
        await splitPane(page);
      },
      make: async (page: Page): Promise<() => Promise<void>> => {
        await dragDivider(page, -250);
        return () => dragDivider(page, 250);
      },
    },
    {
      change: "a side panel opens at the left, and closes",
      before: (): Promise<void> => Promise.resolve(),
      make: async (page: Page): Promise<() => Promise<void>> => {
        await showSidebar(page, true);
        return () => showSidebar(page, false);
      },
    },
    {
      change: "the window is made smaller, and restored",
      before: (): Promise<void> => Promise.resolve(),
      make: async (page: Page): Promise<() => Promise<void>> => {
        await page.setViewportSize({ width: 800, height: 400 });
        return () => page.setViewportSize({ width: 1400, height: 900 });
      },
    },
  ])
    test(`keeps its place when ${layout.change}`, async ({ page }) => {
      const place = await commentOnBoardB(page);
      await layout.before(page);
      await expectHeld(page, place);
      const start = await boxOf(commentBox(page));

      /** Runs `change`, and checks every frame painted while it did. */
      async function through<Answer>(
        change: () => Promise<Answer>,
      ): Promise<Answer> {
        const stop = await recordPainted(page);
        const answer = await change();
        await expectHeld(page, place);
        await nextFrames(page, 3);
        const frames = await stop();
        // The box was seen to move, so the change fell inside the recording.
        expect(
          new Set(frames.map((frame) => JSON.stringify(frame.box))).size,
        ).toBeGreaterThan(1);
        expect(
          frames
            .map((frame) => ({ by: amiss(frame, place), ...frame }))
            .filter((frame) => frame.by > 1),
        ).toEqual([]);
        await expect(field(page)).toBeFocused();
        await expect(field(page)).toHaveText(WORDS);
        return answer;
      }

      const undo = await through(() => layout.make(page));
      // The change moved the box, or the frames above had nothing to show.
      expect(await boxOf(commentBox(page))).not.toEqual(start);
      await through(undo);
      await expect.poll(() => boxOf(commentBox(page))).toEqual(start);
    });
});
