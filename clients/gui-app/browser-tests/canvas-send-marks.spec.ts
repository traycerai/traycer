import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  ACROSS_EDGE,
  answersHeld,
  boardFrame,
  canHoldAnswers,
  commentAndTurnAway,
  commentBox,
  commentOn,
  countDrawings,
  drawingsAsked,
  elementOnScreen,
  expectSentDrawn,
  expectSentPhotographed,
  expectSentWithoutPicture,
  expectSentWithPictureDropped,
  hearAnswers,
  holdAnswers,
  panBy,
  pick,
  pixelsOf,
  PROFILES,
  send,
  sendFixture,
  sendPicked,
  sent,
  serveSendFixture,
  zoomTo,
  type ProbeWindow,
} from "./support/canvas-send.ts";
import { boxOf, waitForRepaint, type Box } from "./support/fixtures.ts";

// Browser regression: a board's page knows nothing of the marks a reader put on
// the canvas, so Send to keeps the window's photograph, which has them, where
// the page's drawing of an element could lack one: where its board's canvas page
// has a sticky note, a Text or a picture, as nobody can tell how far words
// paint, where a line or shape paints into the drawing, and beside any mark
// while a zoom stretches what is drawn. No pixel that the canvas paints of a
// line or shape may lie outside what counts for it.

test.use({ viewport: { width: 1400, height: 900 }, actionTimeout: 10_000 });

async function open(page: Page, query: string): Promise<void> {
  await serveSendFixture(page, (served) => served);
  await page.goto(sendFixture(query));
}

const markNode = (page: Page, mark: string): Locator =>
  page.locator(`.react-flow__node[data-id="note:${mark}"]`);

/** Opens the fixture with one mark, and writes about the first board's element. */
async function commentBesideMark(page: Page, mark: string): Promise<void> {
  await countDrawings(page);
  await open(page, `?marked=${mark}`);
  // One far from the element can be out of the pane.
  await expect(markNode(page, mark)).toBeAttached();
  await commentOn(page, PROFILES);
}

/**
 * The card has the window's photograph, byte for byte. The page was asked for
 * its drawing, once.
 */
async function expectPhotographedOnceAsked(page: Page): Promise<void> {
  await expectSentPhotographed(page);
  expect(await drawingsAsked(page)).toBe(1);
}

/** That, with the mark's colour in the photograph. */
async function expectPhotographedWithMark(page: Page): Promise<void> {
  await expectPhotographedOnceAsked(page);
  const [{ base64 }] = (await sent(page)).captures;
  expect(await pixelsOf(page, base64, "#ff8800")).toBeGreaterThan(0);
}

/** The card has the drawing, and the window was not asked. */
async function expectDrawnOnce(page: Page): Promise<void> {
  await expectSentDrawn(page);
  expect(await drawingsAsked(page)).toBe(1);
}

/** Marks of the kinds that count wherever they are, here far from the element. */
const WITH_WORDS = [
  { mark: "note-far", what: "a sticky note far from it" },
  { mark: "title-far", what: "a Text far from it" },
  { mark: "picture-far", what: "a picture far from it" },
];

/** Texts just above the element, in a script whose letters join. */
const JOINED = [
  { mark: "title-joined-lam-alef", what: "the Text كلا just above it" },
  { mark: "title-joined-naql", what: "the Text نَقْلٌ just above it" },
];

test.describe("on a screen of two pixels for one", () => {
  test.use({ deviceScaleFactor: 2 });

  for (const { mark, what } of WITH_WORDS)
    test(`an element shown well, on a canvas page with ${what}, is photographed and its page is not asked`, async ({
      page,
    }) => {
      await commentBesideMark(page, mark);

      await send(page);

      await expectSentPhotographed(page);
      expect(await drawingsAsked(page)).toBe(0);
    });
});

for (const { mark, what } of [...WITH_WORDS, ...JOINED])
  test(`an element shown at half size, on a canvas page with ${what}, is photographed`, async ({
    page,
  }) => {
    await commentBesideMark(page, mark);
    await zoomTo(page, "50%");

    await send(page);

    await expectPhotographedOnceAsked(page);
  });

/**
 * Moves the first board's element in its page, and waits for the comment box to
 * follow: a press aimed before it has lands beside its button.
 */
async function moveElement(page: Page): Promise<void> {
  const button = commentBox(page).getByRole("button", { name: /^Send to/ });
  const { y: before } = await boxOf(button);
  await page
    .frameLocator('iframe[title="first"]')
    .locator("section")
    .evaluate((section) => {
      section.style.transform = "translateY(100px)";
    });
  // At the board's half size.
  await expect
    .poll(async () => (await boxOf(button)).y - before)
    .toBeCloseTo(50, 0);
  await waitForRepaint(page);
}

for (const { mark, what } of WITH_WORDS)
  test(`an element moved since it was picked, on a canvas page with ${what}, is sent without a picture`, async ({
    page,
  }) => {
    await commentBesideMark(page, mark);
    await zoomTo(page, "50%");
    await moveElement(page);

    await send(page);

    await expectSentWithPictureDropped(page, "boards/first.html");
    expect(await drawingsAsked(page)).toBe(1);
  });

/** Lines and shapes that paint into the element's picture. */
const ACROSS = [
  { mark: "frame-across", what: "a frame" },
  { mark: "oval-across", what: "an oval" },
  { mark: "line-across", what: "a line" },
  { mark: "arrow-head-in", what: "the head alone of an arrow" },
  { mark: "pen-across", what: "a pen circle" },
];

// No two painters round a mark's edge the same, so what counts is a pixel of the
// screen more on each side, which is many of the canvas's when zoomed out.
test("a line less than a pixel of the screen short of an element's picture leaves the photograph", async ({
  page,
}) => {
  await commentBesideMark(page, "line-a-pixel-short");
  await zoomTo(page, "50%");

  await send(page);

  await expectPhotographedOnceAsked(page);
});

for (const { mark, what } of ACROSS)
  test(`${what} in an element's picture, shown at half size, leaves the photograph`, async ({
    page,
  }) => {
    await commentBesideMark(page, mark);
    await zoomTo(page, "50%");

    await send(page);

    await expectPhotographedWithMark(page);
  });

test.describe("on a screen of two pixels for one", () => {
  test.use({ deviceScaleFactor: 2 });

  for (const { mark, what } of ACROSS)
    test(`${what} in the picture of an element partly out of its pane leaves the photograph`, async ({
      page,
    }) => {
      await commentBesideMark(page, mark);
      await panBy(page, ACROSS_EDGE, 0);
      const pane = await boxOf(page.locator("[data-fixture-pane]"));
      const element = await elementOnScreen(page, "first");
      expect(element.x + element.width).toBeGreaterThan(pane.x + pane.width);

      await send(page);

      await expectPhotographedWithMark(page);
    });
});

for (const { mark, what } of [
  { mark: "frame-around", what: "a hollow frame around" },
  { mark: "oval-around", what: "a hollow oval around" },
  { mark: "pen-around", what: "a pen circle around" },
  { mark: "line-beside", what: "a line beside" },
  { mark: "arrow-beside", what: "an arrow beside" },
])
  test(`${what} an element's picture, without touching it, is not in the way of its drawing`, async ({
    page,
  }) => {
    await commentBesideMark(page, mark);

    await send(page);

    await expectDrawnOnce(page);
  });

/**
 * Sends the first board's picked element from the selection's bar, and waits for
 * its drawing to be held from the app. A comment box would keep a mark from
 * being dragged.
 */
async function sendWithDrawingHeld(page: Page, mark: string): Promise<void> {
  await canHoldAnswers(page, "picture");
  await countDrawings(page);
  await open(page, `?marked=${mark}`);
  await expect(markNode(page, mark)).toBeVisible();
  await pick(page, PROFILES);
  await holdAnswers(page);
  await sendPicked(page);
  await expect.poll(() => answersHeld(page)).toBe(1);
}

/**
 * Presses a frame on its left side, as only its line takes a press, takes it so
 * far, and does not let go: the canvas shows it there, and has not kept it there.
 */
async function dragAndHold(
  page: Page,
  mark: string,
  by: { readonly right: number; readonly down: number },
): Promise<void> {
  const from = await boxOf(markNode(page, mark));
  const [x, y] = [from.x + 1, from.y + from.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by.right, y + by.down, { steps: 8 });
}

/** How far from a mark's left side to the element's middle, on screen. */
async function toElement(
  page: Page,
  mark: string,
): Promise<{ readonly right: number; readonly down: number }> {
  const from: Box = await boxOf(markNode(page, mark));
  const to = await elementOnScreen(page, "first");
  return {
    right: to.x + to.width / 2 - from.x,
    down: to.y + to.height / 2 - (from.y + from.height / 2),
  };
}

/** How far down a mark's top is from the element's bottom, on screen. */
async function belowElement(page: Page, mark: string): Promise<number> {
  const element = await elementOnScreen(page, "first");
  return (await boxOf(markNode(page, mark))).y - (element.y + element.height);
}

test("a frame that is being dragged onto an element while its page draws leaves the photograph", async ({
  page,
}) => {
  await sendWithDrawingHeld(page, "frame-below");
  expect(await belowElement(page, "frame-below")).toBeGreaterThan(20);
  await dragAndHold(page, "frame-below", await toElement(page, "frame-below"));
  await expect.poll(() => belowElement(page, "frame-below")).toBeLessThan(0);

  await hearAnswers(page);

  await expectPhotographedWithMark(page);
});

test("a frame that is being dragged off an element's picture while its page draws is not in the way", async ({
  page,
}) => {
  await sendWithDrawingHeld(page, "frame-across");
  expect(await belowElement(page, "frame-across")).toBeLessThan(0);
  await dragAndHold(page, "frame-across", { right: 0, down: 300 });
  // Past the 20px of page around the element, at the board's 60%.
  await expect
    .poll(() => belowElement(page, "frame-across"))
    .toBeGreaterThan(20);

  await hearAnswers(page);

  await expectDrawnOnce(page);
});

/** How far a mark's box ends above an element, on screen. */
async function aboveElement(page: Page, mark: string): Promise<number> {
  const element = await elementOnScreen(page, "first");
  const box = await boxOf(markNode(page, mark));
  return element.y - (box.y + box.height);
}

test("an arrow that is being stretched until its head is in an element's picture leaves the photograph", async ({
  page,
}) => {
  await sendWithDrawingHeld(page, "arrow-to-stretch");
  // A press on its line selects it, which gives it the handles to stretch it.
  const line = await boxOf(markNode(page, "arrow-to-stretch"));
  await page.mouse.click(line.x, line.y + line.height / 2);
  const handle = markNode(page, "arrow-to-stretch").locator(
    ".react-flow__resize-control.handle.bottom.right",
  );
  const from = await boxOf(handle);
  const [x, y] = [from.x + from.width / 2, from.y + from.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  // 60 of the canvas's pixels, at its 60%.
  await page.mouse.move(x, y + 36);
  // The picture begins 12px above the element. The box, which is as far as the
  // line goes, ends short of that, and the head goes on past it.
  await expect
    .poll(() => aboveElement(page, "arrow-to-stretch"))
    .toBeLessThan(20);
  expect(await aboveElement(page, "arrow-to-stretch")).toBeGreaterThan(12);

  await hearAnswers(page);

  await expectPhotographedWithMark(page);
});

interface ZoomHeldWindow extends Window {
  __holdsZoom?: boolean;
}

/**
 * Keeps the canvas in a zoom gesture, its drawn pixels stretched: a Control
 * wheel that moves nothing, in every frame, starts the gesture's quiet time
 * anew. Answers with how to let the gesture end.
 */
async function holdZoomGesture(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    const held: ZoomHeldWindow = window;
    const pane = document.querySelector(".react-flow__pane");
    if (pane === null) throw new Error("no canvas pane");
    held.__holdsZoom = true;
    const turn = (): void => {
      if (held.__holdsZoom !== true) return;
      pane.dispatchEvent(
        new WheelEvent("wheel", {
          ctrlKey: true,
          deltaY: 0,
          bubbles: true,
          cancelable: true,
        }),
      );
      requestAnimationFrame(turn);
    };
    turn();
  });
  return () =>
    page.evaluate(() => {
      (window as ZoomHeldWindow).__holdsZoom = false;
    });
}

/**
 * Zooms the canvas from a quarter to half by Control and wheel, the pointer just
 * above the first board, and leaves what was drawn at a quarter on screen.
 */
async function zoomToHalfByWheel(page: Page): Promise<void> {
  const board = await boxOf(boardFrame(page, "first"));
  await page.mouse.move(board.x + board.width / 2, board.y - 10);
  await page.keyboard.down("Control");
  // A wheel's distance scales by e to the power of -0.003 for each pixel.
  await page.mouse.wheel(0, -Math.log(2) / 0.003);
  await page.keyboard.up("Control");
  await expect(page.getByRole("button", { name: /, zoom$/ })).toHaveText("50%");
  await expect(page.locator(".react-flow__pane")).toHaveCSS(
    "will-change",
    "transform",
  );
}

test("a line just outside an element's picture leaves the photograph while a zoom still stretches the canvas", async ({
  page,
}) => {
  await commentBesideMark(page, "line-short-of-picture");
  await zoomTo(page, "25%");
  await holdZoomGesture(page);
  await zoomToHalfByWheel(page);

  await send(page);

  await expectPhotographedOnceAsked(page);
});

test("the same line, once that zoom has settled, is not in the way of the drawing", async ({
  page,
}) => {
  await commentBesideMark(page, "line-short-of-picture");
  await zoomTo(page, "25%");
  const letGo = await holdZoomGesture(page);
  await zoomToHalfByWheel(page);
  await letGo();
  // Redrawn at half, and the stretched picture gone from the screen.
  await expect(page.locator(".react-flow__pane")).not.toHaveCSS(
    "will-change",
    "transform",
  );
  await expect(page.locator("[data-canvas-stretched]")).toHaveCount(0);

  await send(page);

  await expectDrawnOnce(page);
});

test("a canvas with no mark is drawn while a zoom stretches it", async ({
  page,
}) => {
  await countDrawings(page);
  await open(page, "");
  await commentOn(page, PROFILES);
  await zoomTo(page, "25%");
  await holdZoomGesture(page);
  await zoomToHalfByWheel(page);

  await send(page);

  await expectDrawnOnce(page);
});

for (const ratio of [1, 2])
  test.describe(`on a screen of ${String(ratio)} to one, a board kept from another page`, () => {
    test.use({ deviceScaleFactor: ratio });

    /**
     * Writes about an element of a board whose canvas page has a mark, and turns
     * to the canvas's other page. The board stays loaded there, its own page's
     * marks not shown.
     */
    async function commentAndLeave(page: Page, mark: string): Promise<void> {
      await countDrawings(page);
      await open(page, `?paged&marked=${mark}`);
      await expect(markNode(page, mark)).toBeAttached();
      await commentAndTurnAway(page);
    }

    test("is not drawn where its page has a Text, wherever it stands", async ({
      page,
    }) => {
      await commentAndLeave(page, "title-far");

      await send(page);

      await expectSentWithoutPicture(page, "boards/first.html");
      expect(await drawingsAsked(page)).toBe(1);
    });

    test("is drawn where its page has only a frame, short of the element", async ({
      page,
    }) => {
      await commentAndLeave(page, "frame-down-right");

      await send(page);

      await expectDrawnOnce(page);
    });
  });

/** The kinds of mark that count by where they paint. */
const PAINTED_KINDS = ["rect", "oval", "line", "arrow", "pen"];
/** The kinds that count wherever they are. */
const WHEREVER_KINDS = ["sticky", "title", "image"];

/** A mark that is to paint nothing, by the id the gallery gives it. */
const isUnpainted = (id: string): boolean => id.startsWith("unpainted-");

/** Whether the rule counts a mark of the gallery far from where it is. */
const isCountedFarOff = (page: Page, id: string): Promise<boolean> =>
  page.evaluate((mark) => {
    const probe = (window as ProbeWindow).__sendProbe;
    if (probe === undefined) throw new Error("the fixture has no probe");
    return probe.isCountedIn(mark, {
      x: 3_000,
      y: 3_000,
      width: 10,
      height: 10,
    });
  }, id);

/**
 * For one line or shape of the gallery, alone on the canvas, which is shown at
 * `zoom`: how many pixels its painting changes, how many of those at the
 * painting's edge the rule does not count, and whether it counts any of the
 * mark's box.
 */
async function measure(page: Page, id: string, zoom: number) {
  const node = markNode(page, id);
  await node.evaluate((shown) => shown.setAttribute("data-fixture-shown", ""));
  const box = await boxOf(node);
  // Past its box, as far as an arrow's head reaches.
  const clip = {
    x: Math.floor(box.x) - 40,
    y: Math.floor(box.y) - 40,
    width: Math.ceil(box.width) + 80,
    height: Math.ceil(box.height) + 80,
  };
  const shown = (await page.screenshot({ clip })).toString("base64");
  await node.evaluate((hidden) => hidden.removeAttribute("data-fixture-shown"));
  const hidden = (await page.screenshot({ clip })).toString("base64");
  return page.evaluate(
    async ({ mark, pictures, area, inBox, zoom }) => {
      const probe = (window as ProbeWindow).__sendProbe;
      const canvas = document.querySelector(".react-flow__viewport");
      if (probe === undefined || canvas === null)
        throw new Error("the fixture is not there");
      const origin = canvas.getBoundingClientRect();
      const read = async (png: string): Promise<ImageData> => {
        const image = new Image();
        image.src = `data:image/png;base64,${png}`;
        await image.decode();
        const context = new OffscreenCanvas(
          image.width,
          image.height,
        ).getContext("2d");
        if (context === null) throw new Error("no 2d context");
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, image.width, image.height);
      };
      const [withMark, without] = await Promise.all(pictures.map(read));
      const { width, height } = withMark;
      const isPainted = (x: number, y: number): boolean => {
        const at = (y * width + x) * 4;
        return [0, 1, 2].some(
          (part) => withMark.data[at + part] !== without.data[at + part],
        );
      };
      const ratio = window.devicePixelRatio;
      /** One of the screen's pixels, in the canvas's. */
      const side = 1 / (ratio * zoom);
      /** How much more the rule takes on each side of what it is asked about. */
      const slack = Math.max(1, side);
      // The painted pixels at the edge of the painting, in the canvas's pixels.
      const edge: { readonly x: number; readonly y: number }[] = [];
      let painted = 0;
      for (let y = 1; y < height - 1; y += 1)
        for (let x = 1; x < width - 1; x += 1) {
          if (!isPainted(x, y)) continue;
          painted += 1;
          // What is inside cannot be missed where the edge around it is not.
          if (
            isPainted(x - 1, y) &&
            isPainted(x + 1, y) &&
            isPainted(x, y - 1) &&
            isPainted(x, y + 1)
          )
            continue;
          edge.push({
            x: (area.x - origin.x + x / ratio) / zoom,
            y: (area.y - origin.y + y / ratio) / zoom,
          });
        }
      /**
       * The unseen picture that the rule paints of the mark when it is asked
       * about an area, read once for all its pixels.
       */
      const paintedByRule = (asked: {
        x: number;
        y: number;
        width: number;
        height: number;
      }) => {
        const Real = window.OffscreenCanvas;
        const made: OffscreenCanvas[] = [];
        window.OffscreenCanvas = class extends Real {
          constructor(wide: number, high: number) {
            super(wide, high);
            made.push(this);
          }
        };
        try {
          probe.isCountedIn(mark, asked);
        } finally {
          window.OffscreenCanvas = Real;
        }
        const unseen = made.at(-1);
        const context = unseen?.getContext("2d");
        if (unseen === undefined || !context)
          throw new Error("the rule painted nothing to read");
        // The rule scales a long area down.
        const scale = Math.min(1, unseen.width / (asked.width + 2 * slack));
        const { data } = context.getImageData(
          0,
          0,
          unseen.width,
          unseen.height,
        );
        const isSet = (column: number, row: number): boolean =>
          column >= 0 &&
          row >= 0 &&
          column < unseen.width &&
          row < unseen.height &&
          data[(row * unseen.width + column) * 4 + 3] !== 0;
        const at = (canvas: number, start: number): number =>
          (canvas - (start - slack)) * scale;
        /** As a question of this one pixel would answer, a pixel around it. */
        return (x: number, y: number): boolean => {
          for (
            let row = Math.floor(at(y - slack, asked.y));
            row < Math.ceil(at(y + side + slack, asked.y));
            row += 1
          )
            for (
              let column = Math.floor(at(x - slack, asked.x));
              column < Math.ceil(at(x + side + slack, asked.x));
              column += 1
            )
              if (isSet(column, row)) return true;
          return false;
        };
      };
      let missed = 0;
      if (edge.length > 0) {
        const xs = edge.map((pixel) => pixel.x);
        const ys = edge.map((pixel) => pixel.y);
        const left = xs.reduce((a, b) => Math.min(a, b));
        const top = ys.reduce((a, b) => Math.min(a, b));
        const isCovered = paintedByRule({
          x: left,
          y: top,
          width: xs.reduce((a, b) => Math.max(a, b)) - left + side,
          height: ys.reduce((a, b) => Math.max(a, b)) - top + side,
        });
        missed = edge.filter(({ x, y }) => !isCovered(x, y)).length;
      }
      const isCounted = probe.isCountedIn(mark, {
        x: (inBox.x - origin.x) / zoom,
        y: (inBox.y - origin.y) / zoom,
        width: inBox.width / zoom,
        height: inBox.height / zoom,
      });
      return { id: mark, painted, missed, isCounted };
    },
    { mark: id, pictures: [shown, hidden], area: clip, inBox: box, zoom },
  );
}

for (const ratio of [1, 2])
  test.describe(`on a screen of ${String(ratio)} to one`, () => {
    test.use({ deviceScaleFactor: ratio });

    for (const zoom of [1, 0.5])
      test(`at ${String(zoom * 100)}%, no pixel that the canvas paints of a line or shape lies outside what counts for it, and a mark of any other kind counts wherever it is`, async ({
        page,
      }) => {
        await open(page, "?gallery");
        const gallery = await page.evaluate(() =>
          (window as ProbeWindow).__sendProbe?.gallery(),
        );
        if (gallery === undefined) throw new Error("the fixture has no probe");
        // A kind that the canvas gets has to be one or the other, and be here.
        const kinds = [...gallery.kinds].sort();
        expect([...PAINTED_KINDS, ...WHEREVER_KINDS].sort()).toEqual(kinds);
        expect(
          [...new Set(gallery.marks.map((mark) => mark.kind))].sort(),
        ).toEqual(kinds);
        await expect(
          page.locator('.react-flow__node[data-id^="note:"]'),
        ).toHaveCount(gallery.marks.length);
        await page.addStyleTag({
          content: `.react-flow__viewport{transform:scale(${String(zoom)})!important}
          .react-flow__background,.react-flow__panel,[role="toolbar"]{display:none!important}
          .react-flow__node:not([data-fixture-shown]){visibility:hidden!important}`,
        });

        const farOff: { readonly id: string; readonly isCounted: boolean }[] =
          [];
        const measured = [];
        for (const { id, kind } of gallery.marks) {
          const isWherever = WHEREVER_KINDS.includes(kind);
          farOff.push({ id, isCounted: await isCountedFarOff(page, id) });
          if (!isWherever) measured.push(await measure(page, id, zoom));
        }

        expect({
          outside: measured.filter((mark) => mark.missed > 0),
          // Each of the others paints something, or the check of it says nothing.
          silent: measured.filter(
            (mark) => mark.painted === 0 && !isUnpainted(mark.id),
          ),
          // Ink that paints nothing must not stand in the way of a drawing.
          unpainted: measured.filter(
            (mark) =>
              isUnpainted(mark.id) && (mark.painted > 0 || mark.isCounted),
          ),
          countedFarOff: farOff
            .filter((mark) => mark.isCounted)
            .map((mark) => mark.id),
        }).toEqual({
          outside: [],
          silent: [],
          unpainted: [],
          countedFarOff: gallery.marks
            .filter((mark) => WHEREVER_KINDS.includes(mark.kind))
            .map((mark) => mark.id),
        });
      });
  });
