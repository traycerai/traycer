import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  ACROSS_EDGE,
  answersHeld,
  canHoldAnswers,
  commentOn,
  countDrawings,
  drawingsAsked,
  elementOnScreen,
  expectSentDrawn,
  expectSentPhotographed,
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
import { boxOf, type Box } from "./support/fixtures.ts";

// Browser regression: a board's page knows nothing of the marks a reader put on
// the canvas, so where one covers any of the picture it would draw of an element,
// Send to keeps the window's photograph, which has the mark. What a mark covers
// is worked out from the canvas's data, and no pixel that the canvas paints of a
// mark may lie outside it.

test.use({ viewport: { width: 1400, height: 900 }, actionTimeout: 10_000 });

async function open(page: Page, query: string): Promise<void> {
  await serveSendFixture(page, (served) => served);
  await page.goto(sendFixture(query));
}

/**
 * Opens the fixture with one mark, and writes about the first board's element.
 * `asked` is the fixture's query for it, the mark's name and what else it takes.
 */
async function commentBesideMark(
  page: Page,
  asked: string,
  mark: string,
): Promise<void> {
  await countDrawings(page);
  await open(page, `?marked=${asked}`);
  await expect(markNode(page, mark)).toBeVisible();
  await commentOn(page, PROFILES);
}

const markNode = (page: Page, mark: string): Locator =>
  page.locator(`.react-flow__node[data-id="note:${mark}"]`);

/**
 * The card has the window's photograph, byte for byte, with the mark in it. The
 * page was asked for its drawing, once.
 */
async function expectPhotographedWithMark(
  page: Page,
  colour: string,
): Promise<void> {
  await expectSentPhotographed(page);
  const [{ base64 }] = (await sent(page)).captures;
  expect(await pixelsOf(page, base64, colour)).toBeGreaterThan(0);
  expect(await drawingsAsked(page)).toBe(1);
}

/**
 * The card has the window's photograph, byte for byte, with the words of a mark
 * whose box ends above it. The page was asked for its drawing, once.
 */
async function expectPhotographedWithWords(
  page: Page,
  mark: string,
): Promise<void> {
  await expectSentPhotographed(page);
  const [{ rect }] = (await sent(page)).captures;
  const box = await boxOf(markNode(page, mark));
  expect(box.y + box.height).toBeLessThan(rect.y);
  // Something of the mark shows there all the same.
  const withMark = await page.screenshot({ clip: rect });
  await markNode(page, mark).evaluate((node) => {
    node.style.opacity = "0";
  });
  expect((await page.screenshot({ clip: rect })).equals(withMark)).toBe(false);
  expect(await drawingsAsked(page)).toBe(1);
}

/** The card has the drawing, and the window was not asked. */
async function expectDrawnOnce(page: Page): Promise<void> {
  await expectSentDrawn(page);
  expect(await drawingsAsked(page)).toBe(1);
}

const TOUCHING = [
  { mark: "note-across", what: "a sticky note", colour: "#ffee00" },
  { mark: "pen-across", what: "a pen circle", colour: "#ff8800" },
  { mark: "frame-across", what: "a frame", colour: "#ff8800" },
];

for (const { mark, what, colour } of TOUCHING)
  test(`${what} in an element's picture, shown at half size, leaves the photograph`, async ({
    page,
  }) => {
    await commentBesideMark(page, mark, mark);
    await zoomTo(page, "50%");

    await send(page);

    await expectPhotographedWithMark(page, colour);
  });

test.describe("on a screen of two pixels for one", () => {
  test.use({ deviceScaleFactor: 2 });

  for (const { mark, what, colour } of TOUCHING)
    test(`${what} in the picture of an element partly out of its pane leaves the photograph`, async ({
      page,
    }) => {
      await commentBesideMark(page, mark, mark);
      await panBy(page, ACROSS_EDGE, 0);
      const pane = await boxOf(page.locator("[data-fixture-pane]"));
      const element = await elementOnScreen(page, "first");
      expect(element.x + element.width).toBeGreaterThan(pane.x + pane.width);

      await send(page);

      await expectPhotographedWithMark(page, colour);
    });
});

for (const [mark, what] of [
  ["frame-around", "a hollow frame"],
  ["pen-around", "a pen circle"],
])
  test(`${what} that goes around an element's picture without touching it is not in the way of its drawing`, async ({
    page,
  }) => {
    await commentBesideMark(page, mark, mark);

    await send(page);

    await expectDrawnOnce(page);
  });

test("an arrow of which only the head is in an element's picture leaves the photograph", async ({
  page,
}) => {
  await commentBesideMark(page, "arrow-head-in", "arrow-head-in");

  await send(page);

  await expectPhotographedWithMark(page, "#ff8800");
});

// A canvas that can only be looked at does not grow a note with its words, and
// a Text's line can be far taller than its box anywhere.
for (const [mark, canvas, what] of [
  [
    "note-words-hang",
    "&viewed",
    "a sticky note's words that hang out of it, on a canvas that is only viewed,",
  ],
  ["title-words-hang", "", "a Text's line that is taller than its box"],
])
  test(`${what} leave the photograph where they are in an element's picture`, async ({
    page,
  }) => {
    await commentBesideMark(page, `${mark}${canvas}`, mark);
    await zoomTo(page, "50%");

    await send(page);

    await expectPhotographedWithWords(page, mark);
  });

test("a sticky note whose words fit, short of an element's picture, is not in the way of its drawing", async ({
  page,
}) => {
  await commentBesideMark(page, "note-words-fit", "note-words-fit");

  await send(page);

  await expectDrawnOnce(page);
});

test("a sticky note of which only the shadow can be in an element's picture leaves the photograph", async ({
  page,
}) => {
  await commentBesideMark(page, "note-shadow-in", "note-shadow-in");

  await send(page);

  // The note itself ends short of the picture, and short of the photograph's.
  await expectSentPhotographed(page);
  expect(await drawingsAsked(page)).toBe(1);
});

/**
 * Presses a mark and takes it so far, and does not let go: the canvas shows it
 * there, and has not kept it there.
 */
async function dragAndHold(
  page: Page,
  mark: string,
  by: { readonly right: number; readonly down: number },
): Promise<void> {
  const from = await boxOf(markNode(page, mark));
  const [x, y] = [from.x + from.width / 2, from.y + from.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by.right, y + by.down, { steps: 8 });
}

/** How far from a mark's middle to the element's, on screen. */
async function toElement(
  page: Page,
  mark: string,
): Promise<{ readonly right: number; readonly down: number }> {
  const from: Box = await boxOf(markNode(page, mark));
  const to = await elementOnScreen(page, "first");
  return {
    right: to.x + to.width / 2 - (from.x + from.width / 2),
    down: to.y + to.height / 2 - (from.y + from.height / 2),
  };
}

/** How far down a mark's top is from the element's bottom, on screen. */
async function belowElement(page: Page, mark: string): Promise<number> {
  const element = await elementOnScreen(page, "first");
  return (await boxOf(markNode(page, mark))).y - (element.y + element.height);
}

/**
 * Sends the first board's picked element from the selection's bar, and waits for
 * its drawing to be held from the app. A comment box would keep a note from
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

test("a note that is being dragged onto an element while its page draws leaves the photograph", async ({
  page,
}) => {
  await sendWithDrawingHeld(page, "note-below");
  expect(await belowElement(page, "note-below")).toBeGreaterThan(20);
  await dragAndHold(page, "note-below", await toElement(page, "note-below"));
  await expect.poll(() => belowElement(page, "note-below")).toBeLessThan(0);

  await hearAnswers(page);

  await expectPhotographedWithMark(page, "#ffee00");
});

test("a note that is being dragged off an element's picture while its page draws is not in the way", async ({
  page,
}) => {
  await sendWithDrawingHeld(page, "note-across");
  expect(await belowElement(page, "note-across")).toBeLessThan(0);
  await dragAndHold(page, "note-across", { right: 0, down: 300 });
  // Past the 20px of page around the element, at the board's 60%.
  await expect
    .poll(() => belowElement(page, "note-across"))
    .toBeGreaterThan(20);

  await hearAnswers(page);

  await expectDrawnOnce(page);
});

/** A mark that is to paint nothing, by the id the gallery gives it. */
const isUnpainted = (id: string): boolean => id.startsWith("unpainted-");

/**
 * For one mark of the gallery, alone on the canvas at one of the app's pixels for
 * each of its own: how many pixels its painting changes, how many of those at
 * the painting's edge the rule does not count, and whether it counts any of the
 * mark's box.
 */
async function measure(page: Page, id: string) {
  const node = markNode(page, id);
  await node.evaluate((shown) => shown.setAttribute("data-fixture-shown", ""));
  const box = await boxOf(node);
  // Past its box, as far as an arrow's head or a note's shadow reaches, and to
  // the pane's edge and well below for words that leave it.
  const pane = await boxOf(page.locator("[data-fixture-pane]"));
  const [x, y] = [Math.floor(box.x) - 40, Math.floor(box.y) - 40];
  const clip = {
    x,
    y,
    width: Math.floor(pane.x + pane.width) - x,
    height: Math.ceil(box.height) + 340,
  };
  const shown = (await page.screenshot({ clip })).toString("base64");
  await node.evaluate((hidden) => hidden.removeAttribute("data-fixture-shown"));
  const hidden = (await page.screenshot({ clip })).toString("base64");
  return page.evaluate(
    async ({ mark, pictures, area, inBox }) => {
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
            x: area.x - origin.x + x / ratio,
            y: area.y - origin.y + y / ratio,
          });
        }
      /**
       * The unseen picture that the rule paints of the mark when it is asked
       * about an area, and where on the canvas its pixels are. It is asked once:
       * a question for each pixel lays out a Note's words each time.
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
        // The rule takes a pixel more on each side, and scales down a long one.
        const scale = Math.min(1, unseen.width / (asked.width + 2));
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
          (canvas - (start - 1)) * scale;
        /** As a question of this one pixel would answer, a pixel around it. */
        return (x: number, y: number): boolean => {
          for (
            let row = Math.floor(at(y - 1, asked.y));
            row < Math.ceil(at(y + 1 / ratio + 1, asked.y));
            row += 1
          )
            for (
              let column = Math.floor(at(x - 1, asked.x));
              column < Math.ceil(at(x + 1 / ratio + 1, asked.x));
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
          width: xs.reduce((a, b) => Math.max(a, b)) - left + 1 / ratio,
          height: ys.reduce((a, b) => Math.max(a, b)) - top + 1 / ratio,
        });
        missed = edge.filter(({ x, y }) => !isCovered(x, y)).length;
      }
      const isCounted = probe.isCountedIn(mark, {
        x: inBox.x - origin.x,
        y: inBox.y - origin.y,
        width: inBox.width,
        height: inBox.height,
      });
      return { id: mark, painted, missed, isCounted };
    },
    { mark: id, pictures: [shown, hidden], area: clip, inBox: box },
  );
}

for (const ratio of [1, 2])
  test.describe(`on a screen of ${String(ratio)} to one`, () => {
    // Wide enough for the longest line that leaves its box.
    test.use({
      viewport: { width: 2300, height: 1400 },
      deviceScaleFactor: ratio,
    });

    for (const [canvas, how] of [
      ["", "that can be edited"],
      ["&viewed", "that is only viewed"],
    ])
      test(`no pixel that a canvas ${how} paints of a mark, of any kind it has, lies outside what counts as covered`, async ({
        page,
      }) => {
        await open(page, `?gallery${canvas}`);
        const gallery = await page.evaluate(() =>
          (window as ProbeWindow).__sendProbe?.gallery(),
        );
        if (gallery === undefined) throw new Error("the fixture has no probe");
        // A kind that the canvas gets needs its marks in the gallery.
        expect([...gallery.shownKinds].sort()).toEqual(
          [...gallery.kinds].sort(),
        );
        await expect(
          page.locator('.react-flow__node[data-id^="note:"]'),
        ).toHaveCount(gallery.ids.length);
        await page.addStyleTag({
          content: `.react-flow__viewport{transform:none!important}
          .react-flow__background,.react-flow__panel,[role="toolbar"]{display:none!important}
          .react-flow__node:not([data-fixture-shown]){visibility:hidden!important}`,
        });

        const measured = [];
        for (const id of gallery.ids) measured.push(await measure(page, id));

        expect({
          outside: measured.filter((mark) => mark.missed > 0),
          // Each of the others paints something, or the check of it says nothing.
          // A Text is its words alone, so a transparent one can paint nothing:
          // that it counts costs no more than a photograph.
          silent: measured
            .filter(
              (mark) =>
                mark.painted === 0 &&
                !isUnpainted(mark.id) &&
                mark.id !== "titleTransparent",
            )
            .map((mark) => mark.id),
          // Ink that paints nothing must not stand in the way of a drawing.
          unpainted: measured.filter(
            (mark) =>
              isUnpainted(mark.id) && (mark.painted > 0 || mark.isCounted),
          ),
        }).toEqual({ outside: [], silent: [], unpainted: [] });
      });
  });
