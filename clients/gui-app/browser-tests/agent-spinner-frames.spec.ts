import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// `AgentSpinningDots` keeps every frame in the DOM and shows one, so that a
// frame change costs no layout. It has to look and copy exactly as a box
// holding that one glyph as its text would. Layout, painted pixels, the text a
// selection reads and whether Blink laid out are what jsdom cannot decide.
// The fixture draws the production spinner beside such a reference box in each
// place; the page's clock is paused, so each frame is stepped to.

const CONTEXTS = [
  "status-glyph",
  "flex-row-size-3",
  "sentence",
  "sentence-size-3",
  // Each of these hands the box a `text-align` or a direction other than the
  // start of a left-to-right line; a `<button>` centres by default.
  "button",
  "button-sm",
  "icon-button",
  "text-center",
  "text-right",
  "sentence-rtl",
];
/** The places whose text can be selected; a `Button`'s label cannot. */
const SENTENCES = [
  "sentence",
  "sentence-size-3",
  "text-center",
  "text-right",
  "sentence-rtl",
];

/** `AgentSpinningDots`' `dots` preset: these ten glyphs, 80 ms each. */
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const FRAME_MS = 80;

async function openFixture(page: Page): Promise<void> {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:00:01Z"));
  await page.goto(fixture("agent-spinner-frames"));
  await expect(page.getByTestId("box")).toHaveCount(CONTEXTS.length * 2);
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

function spinnerIn(page: Page, context: string): Locator {
  return page.getByTestId(`${context}-spinner`);
}

function referenceIn(page: Page, context: string): Locator {
  return page.getByTestId(`${context}-reference`);
}

/** The glyphs the spinner's box would paint: one, when it is right. */
function paintedGlyphs(place: Locator): Promise<string> {
  return place.getByTestId("box").evaluate((box) =>
    [box, ...box.querySelectorAll("*")]
      .filter(
        (element) =>
          element.childElementCount === 0 &&
          getComputedStyle(element).visibility === "visible",
      )
      .map((element) => element.textContent.trim())
      .join(""),
  );
}

/**
 * Where the box and the glyph it shows are laid out, from the place's top left
 * corner. Finer than a screenshot: paint snaps text to whole pixels, so a half
 * pixel can move a glyph in one position on the page and not in another.
 */
function layoutOf(place: Locator): Promise<{
  readonly box: readonly number[];
  readonly glyph: readonly number[];
}> {
  return place.evaluate((root) => {
    const box = root.querySelector('[data-testid="box"]');
    if (box === null) throw new Error("no box");
    const shown = [box, ...box.querySelectorAll("*")].find(
      (element) =>
        element.childElementCount === 0 &&
        getComputedStyle(element).visibility === "visible",
    );
    if (shown === undefined) throw new Error("no shown glyph");
    const text = document.createRange();
    text.selectNodeContents(shown);
    const origin = root.getBoundingClientRect();
    const relative = (rect: DOMRect): number[] => [
      rect.x - origin.x,
      rect.y - origin.y,
      rect.width,
      rect.height,
    ];
    return {
      box: relative(box.getBoundingClientRect()),
      glyph: relative(text.getBoundingClientRect()),
    };
  });
}

/** Writes the reference box's one text node, as a text-writing spinner would. */
async function writeReference(place: Locator, glyph: string): Promise<void> {
  await place.getByTestId("box").evaluate((box, text) => {
    const node = box.firstChild;
    if (!(node instanceof Text)) throw new Error("reference has no text node");
    node.data = text;
  }, glyph);
}

function copiedSentence(place: Locator): Promise<string> {
  return place.locator("[data-sentence]").evaluate((sentence) => {
    const selection = window.getSelection();
    if (selection === null) throw new Error("no selection");
    selection.selectAllChildren(sentence);
    const text = selection.toString();
    selection.removeAllRanges();
    return text;
  });
}

for (const deviceScaleFactor of [1, 2]) {
  test.describe(`at device scale ${String(deviceScaleFactor)}`, () => {
    test.use({ deviceScaleFactor });

    for (const context of CONTEXTS) {
      test(`${context}: every frame is laid out and painted as a box holding that glyph is`, async ({
        page,
      }) => {
        await openFixture(page);
        const differing: string[] = [];
        for (const [index, glyph] of FRAMES.entries()) {
          if (index > 0) await page.clock.runFor(FRAME_MS);
          expect(await paintedGlyphs(spinnerIn(page, context))).toBe(glyph);
          await writeReference(referenceIn(page, context), glyph);
          expect(await layoutOf(spinnerIn(page, context))).toEqual(
            await layoutOf(referenceIn(page, context)),
          );
          // The whole place, so a glyph that moved within its line, or painted
          // outside its box, differs too.
          const spinner = await spinnerIn(page, context).screenshot();
          const reference = await referenceIn(page, context).screenshot();
          if (!spinner.equals(reference)) differing.push(glyph);
        }
        expect(differing).toEqual([]);
      });
    }
  });
}

for (const context of SENTENCES) {
  test(`${context}: text copied across the spinner reads as it does across a plain glyph`, async ({
    page,
  }) => {
    await openFixture(page);
    for (const [index, glyph] of FRAMES.entries()) {
      if (index > 0) await page.clock.runFor(FRAME_MS);
      await writeReference(referenceIn(page, context), glyph);
      const reference = await copiedSentence(referenceIn(page, context));
      expect(reference).toBe(`Running ${glyph} tool`);
      expect(await copiedSentence(spinnerIn(page, context))).toBe(reference);
    }
  });
}

test("a frame change lays nothing out, where writing the glyph's text does", async ({
  page,
}) => {
  await openFixture(page);
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Performance.enable");
  const layoutCount = async (): Promise<number> => {
    // Brings style and layout up to date first, so a pending layout is counted.
    await page.evaluate(() => document.body.getBoundingClientRect().height);
    const { metrics } = await devtools.send("Performance.getMetrics");
    const metric = metrics.find((entry) => entry.name === "LayoutCount");
    if (metric === undefined) throw new Error("Chrome reports no LayoutCount");
    return metric.value;
  };
  const changes = [...FRAMES.slice(1), FRAMES[0]];

  const beforeSpinners = await layoutCount();
  const painted: string[] = [];
  for (let change = 0; change < changes.length; change += 1) {
    await page.clock.runFor(FRAME_MS);
    await layoutCount();
    painted.push(await paintedGlyphs(spinnerIn(page, "sentence")));
  }
  expect(painted).toEqual(changes);
  expect((await layoutCount()) - beforeSpinners).toBe(0);

  // The control: the same ten glyph changes written as text are layouts this
  // count sees.
  const beforeReference = await layoutCount();
  for (const glyph of changes) {
    await writeReference(referenceIn(page, "sentence"), glyph);
    await layoutCount();
  }
  expect((await layoutCount()) - beforeReference).toBeGreaterThanOrEqual(
    changes.length,
  );
});
