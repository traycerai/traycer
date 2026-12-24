import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A bot's row in the Bots panel says what the bot is doing and carries Needs
// you and Failed beside it, in dark, at the desktop column (1280 wide) and in
// the phone's drawer (390 and 360 wide). Eight bots at once: Working; Waiting;
// Working with Needs you; Waiting with Failed; Replied with Needs you and
// Failed; Idle; and a "Changelog writer" that works and one that waits, each
// with both labels.
//
// The claims are the words on each row, the labels where they are set, no
// digit but a resting bot's time, and, where the room runs short, the one fold
// the marks make: the activity's word is always drawn whole, the resting time
// goes first, then the labels become their dot and icon with their words left
// for a screen reader, and nothing is drawn past its row's edge. The same
// holds in the task's hover card and the phone's open-tabs menu, where a bot's
// name also keeps a readable floor.
//
// Pictures, saved with the test's output path: rows-1280.png, rows-390.png and
// rows-360.png; rows-390-working-both-labels.png and
// rows-360-working-both-labels.png; row-256-name-focused.png (a 256 wide
// desktop list with the name focused, "…" showing); card-390.png,
// menu-390.png and menu-360.png.

/**
 * The page's local time in every test, so a resting bot always says 1:11 PM: at
 * 390 the phone menu holds that beside a one-letter name.
 */
const TIME_THAT_FITS = new Date("2026-12-22T13:12:00");
/** A resting bot then says 12:47 AM, a few pixels more than that menu holds. */
const TIME_TOO_WIDE = new Date("2026-12-22T00:48:00");

test.beforeEach(async ({ context }) => {
  await context.clock.install({ time: TIME_THAT_FITS });
});

const IDS = {
  working: "bot-state-working",
  waiting: "bot-state-waiting",
  workingAsks: "bot-state-working-asks",
  waitingFailed: "bot-state-waiting-failed",
  replied: "bot-state-replied",
  idle: "bot-state-idle",
  workingBoth: "bot-state-working-both",
  waitingBoth: "bot-state-waiting-both",
} as const;

interface Expected {
  readonly id: string;
  readonly word: string;
  /** Whether it says when, as a resting bot does. */
  readonly time: boolean;
  readonly needsYou: boolean;
  readonly failed: boolean;
  readonly dots: boolean;
}

const EXPECTED: ReadonlyArray<Expected> = [
  {
    id: IDS.working,
    word: "Working",
    time: false,
    needsYou: false,
    failed: false,
    dots: true,
  },
  {
    id: IDS.waiting,
    word: "Waiting",
    time: false,
    needsYou: false,
    failed: false,
    dots: false,
  },
  {
    id: IDS.workingAsks,
    word: "Working",
    time: false,
    needsYou: true,
    failed: false,
    dots: true,
  },
  {
    id: IDS.waitingFailed,
    word: "Waiting",
    time: false,
    needsYou: false,
    failed: true,
    dots: false,
  },
  {
    id: IDS.replied,
    word: "Replied",
    time: true,
    needsYou: true,
    failed: true,
    dots: false,
  },
  {
    id: IDS.idle,
    word: "Idle",
    time: true,
    needsYou: false,
    failed: false,
    dots: false,
  },
  {
    id: IDS.workingBoth,
    word: "Working",
    time: false,
    needsYou: true,
    failed: true,
    dots: true,
  },
  {
    id: IDS.waitingBoth,
    word: "Waiting",
    time: false,
    needsYou: true,
    failed: true,
    dots: false,
  },
];

/**
 * The drawer is 87% of the screen wide, less its border; the list inside it
 * pads each side by 0.5rem. These are the columns the rows are drawn in.
 */
function drawerWidth(screen: number): number {
  return Math.floor(screen * 0.87) - 1;
}

const FORMS = [
  {
    name: "1280",
    width: 1280,
    height: 800,
    query: "?states&theme=dark",
    column: 320,
  },
  {
    name: "390",
    width: 390,
    height: 844,
    query: `?states&theme=dark&drawer=1&col=${String(drawerWidth(390) - 16)}`,
    column: drawerWidth(390) - 16,
  },
  {
    name: "360",
    width: 360,
    height: 800,
    query: `?states&theme=dark&drawer=1&col=${String(drawerWidth(360) - 16)}`,
    column: drawerWidth(360) - 16,
  },
] as const;

function rowOf(page: Page, chatId: string): Locator {
  return page.locator(
    `[data-testid="task-panel-bot-row"][data-chat-id="${chatId}"]`,
  );
}

/** The parts of a bot's marks that are drawn, not the hidden copies it measures with. */
const DRAWN_PART =
  '[data-testid="bot-activity-word"], [data-testid="bot-activity-time"], [data-testid="bot-needs-you-label"], [data-testid="side-tab-failed-chip"], [data-testid="bot-failed-glyph"]';

interface MarksReading {
  readonly fit: string | null;
  readonly word: string;
  readonly wordCut: boolean;
  readonly wordInside: boolean;
  readonly timeShown: boolean | null;
  readonly timeUnseen: boolean | null;
  readonly needsYouWordShown: boolean | null;
  readonly chips: number;
  readonly glyphs: number;
  readonly dots: number;
  readonly partsOutside: ReadonlyArray<string>;
  readonly marksInsideRow: boolean;
  readonly rowScrolls: boolean;
  readonly failureAligned: boolean | null;
  readonly failureInside: boolean | null;
}

/**
 * What a row's marks draw and where, read in the page: whole-word and fold
 * claims are boxes, so they are measured, not read off the text.
 */
function readMarks(row: Locator): Promise<MarksReading> {
  return row.evaluate((rowElement, drawnPart) => {
    const marks = rowElement.querySelector('[data-testid="bot-state-marks"]');
    if (!(marks instanceof HTMLElement))
      throw new Error("the row has no marks");
    const drawn = (selector: string): HTMLElement[] =>
      Array.from(marks.querySelectorAll<HTMLElement>(selector)).filter(
        (part) => part.closest("[inert]") === null,
      );
    const within = (inner: DOMRect, outer: DOMRect): boolean =>
      inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5;
    const markBox = marks.getBoundingClientRect();
    const word = drawn('[data-testid="bot-activity-word"]').at(0);
    const time = drawn('[data-testid="bot-activity-time"]').at(0);
    const needsYou = drawn('[data-testid="bot-needs-you-label"]').at(0);
    const failure = drawn(
      '[data-testid="side-tab-failed-chip"], [data-testid="bot-failed-glyph"]',
    ).at(0);
    const failureGeometry = (): {
      aligned: boolean | null;
      inside: boolean | null;
    } => {
      if (failure === undefined || word === undefined)
        return { aligned: null, inside: null };
      const failureBox = failure.getBoundingClientRect();
      const wordBox = word.getBoundingClientRect();
      const rowBox = rowElement.getBoundingClientRect();
      return {
        aligned:
          Math.abs(
            (failureBox.top + failureBox.bottom) / 2 -
              (wordBox.top + wordBox.bottom) / 2,
          ) <= 0.5,
        inside:
          failureBox.top >= markBox.top - 0.5 &&
          failureBox.bottom <= markBox.bottom + 0.5 &&
          failureBox.top >= rowBox.top - 0.5 &&
          failureBox.bottom <= rowBox.bottom + 0.5,
      };
    };
    const failurePosition = failureGeometry();
    const needsYouWordShown =
      needsYou !== undefined &&
      Array.from(needsYou.querySelectorAll("span")).some(
        (part) =>
          part.textContent === "Needs you" &&
          !part.classList.contains("sr-only"),
      );
    const unseen = (part: HTMLElement): boolean =>
      part.classList.contains("sr-only") &&
      part.getBoundingClientRect().width <= 1.5;
    const outside = drawn(drawnPart)
      .filter((part) => !part.classList.contains("sr-only"))
      .filter((part) => !within(part.getBoundingClientRect(), markBox))
      .map((part) => part.getAttribute("data-testid") ?? part.tagName);
    return {
      fit: marks.getAttribute("data-marks-fit"),
      word: word?.textContent ?? "",
      wordCut: word === undefined || word.scrollWidth > word.clientWidth + 1,
      wordInside:
        word !== undefined && within(word.getBoundingClientRect(), markBox),
      timeShown:
        time === undefined ? null : !time.classList.contains("sr-only"),
      timeUnseen: time === undefined ? null : unseen(time),
      needsYouWordShown: needsYou === undefined ? null : needsYouWordShown,
      chips: drawn('[data-testid="side-tab-failed-chip"]').length,
      glyphs: drawn('[data-testid="bot-failed-glyph"]').length,
      dots: drawn(".working-dots").length,
      partsOutside: outside,
      marksInsideRow:
        markBox.right <= rowElement.getBoundingClientRect().right + 0.5,
      rowScrolls: rowElement.scrollWidth > rowElement.clientWidth + 1,
      failureAligned: failurePosition.aligned,
      failureInside: failurePosition.inside,
    };
  }, DRAWN_PART);
}

/** The folds the marks make, as `data-marks-fit` says them, for one reading. */
function expectFold(
  reading: MarksReading,
  expected: Expected,
  at: string,
): void {
  const label = `${expected.id} at ${at}`;
  expect(reading.word, `${label}: its word, whole`).toBe(expected.word);
  expect(reading.wordCut, `${label}: the word is not cut`).toBe(false);
  expect(reading.wordInside, `${label}: the word is inside its marks`).toBe(
    true,
  );
  expect(
    reading.partsOutside,
    `${label}: nothing drawn past the marks`,
  ).toEqual([]);
  expect(reading.marksInsideRow, `${label}: the marks end inside the row`).toBe(
    true,
  );
  expect(reading.rowScrolls, `${label}: the row does not scroll sideways`).toBe(
    false,
  );
  if (expected.failed) {
    expect(
      reading.failureAligned,
      `${label}: Failed aligns with activity`,
    ).toBe(true);
    expect(reading.failureInside, `${label}: Failed stays inside the row`).toBe(
      true,
    );
  }
  if (reading.fit === "full") {
    expect(reading.timeShown, `${label}: the time, while it fits`).toBe(
      expected.time ? true : null,
    );
    expect(reading.chips, label).toBe(expected.failed ? 1 : 0);
    expect(reading.glyphs, label).toBe(0);
    if (expected.needsYou) {
      expect(reading.needsYouWordShown, `${label}: Needs you in words`).toBe(
        true,
      );
    }
    return;
  }
  if (reading.fit === "no-time") {
    // The time goes first; the labels keep their words.
    if (expected.time) {
      expect(reading.timeShown, `${label}: the time folded`).toBe(false);
      expect(
        reading.timeUnseen,
        `${label}: and is left for a screen reader`,
      ).toBe(true);
    }
    expect(reading.chips, label).toBe(expected.failed ? 1 : 0);
    expect(reading.glyphs, label).toBe(0);
    if (expected.needsYou) {
      expect(reading.needsYouWordShown, `${label}: Needs you in words`).toBe(
        true,
      );
    }
    return;
  }
  expect(reading.fit, `${label}: one of the three folds`).toBe("glyphs");
  if (expected.time) {
    expect(reading.timeShown, `${label}: the time folded`).toBe(false);
  }
  expect(reading.chips, `${label}: the chip is its icon`).toBe(0);
  expect(reading.glyphs, label).toBe(expected.failed ? 1 : 0);
  if (expected.needsYou) {
    expect(reading.needsYouWordShown, `${label}: Needs you as its dot`).toBe(
      false,
    );
  }
}

for (const form of FORMS) {
  test.describe(`bot rows in dark at ${form.name}`, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      colorScheme: "dark",
    });

    test.beforeEach(async ({ page }) => {
      await page.goto(`${fixture("task-panel-bot-row")}${form.query}`);
      await page.waitForFunction("window.__botRowProbe?.ready === true");
      await expect(rowOf(page, IDS.working)).toBeVisible();
      // The pointer out of the way, so no row shows its hover state.
      await page.mouse.move(1, form.height - 10);
      await nextFrames(page, 6);
    });

    test("each row says its words and carries the labels that hold", async ({
      page,
    }, testInfo) => {
      expect(
        await page.evaluate(() =>
          document.documentElement.classList.contains("dark"),
        ),
        "the page is drawn dark",
      ).toBe(true);
      await expect(page.getByTestId("task-panel-bot-row")).toHaveCount(
        EXPECTED.length,
      );

      for (const expected of EXPECTED) {
        const row = rowOf(page, expected.id);
        // The activity's word is its own part, whole, whatever else folds.
        await expect(row.getByTestId("bot-activity-word")).toHaveText(
          expected.word,
        );
        await expect(row.getByTestId("bot-needs-you-label")).toHaveCount(
          expected.needsYou ? 1 : 0,
        );
        const reading = await readMarks(row);
        expect(reading.dots, `${expected.id}: its typing dots`).toBe(
          expected.dots ? 1 : 0,
        );
        // No count, and no digit on the line but a resting bot's time.
        await expect(row).not.toContainText(/workers?/i);
        const digits = await row.evaluate((rowElement, drawnPart) => {
          const marks = rowElement.querySelector(
            '[data-testid="bot-state-marks"]',
          );
          if (marks === null) return [];
          return Array.from(marks.querySelectorAll<HTMLElement>(drawnPart))
            .filter((part) => part.closest("[inert]") === null)
            .filter(
              (part) =>
                part.getAttribute("data-testid") !== "bot-activity-time",
            )
            .map((part) => part.textContent)
            .filter((text) => /\d/.test(text));
        }, DRAWN_PART);
        expect(digits, `${expected.id} has no digit but its time`).toEqual([]);
        expectFold(reading, expected, form.name);
        // At the desktop column nothing needs to fold.
        if (form.name === "1280") {
          expect(reading.fit, `${expected.id} fits whole`).toBe("full");
        }
      }

      await expect(
        rowOf(page, IDS.workingAsks).getByTestId("bot-needs-you-label"),
      ).toHaveText("Needs you: approve an action");
      await expect(
        rowOf(page, IDS.replied).getByTestId("bot-needs-you-label"),
      ).toHaveText("Needs you: a question");

      await page.screenshot({
        path: testInfo.outputPath(`rows-${form.name}.png`),
      });
      if (form.name !== "1280") {
        await rowOf(page, IDS.workingBoth).screenshot({
          path: testInfo.outputPath(
            `rows-${form.name}-working-both-labels.png`,
          ),
        });
      }
    });

    test("the marks' hidden measuring copy draws Failed in the same box as the drawn chip", async ({
      page,
    }, testInfo) => {
      test.skip(form.name === "360", "measured at 1280 and 390");
      const readings = [];
      for (const expected of EXPECTED.filter((entry) => entry.failed)) {
        const row = rowOf(page, expected.id);
        const reading = await row.evaluate((rowElement) => {
          const marks = rowElement.querySelector(
            '[data-testid="bot-state-marks"]',
          );
          if (
            marks === null ||
            marks.getAttribute("data-marks-fit") !== "full"
          ) {
            return null;
          }
          const chip = marks.querySelector<HTMLElement>(
            '[data-testid="side-tab-failed-chip"]',
          );
          const copy = marks
            .querySelector("[inert]")
            ?.children.item(0)
            ?.querySelector<HTMLElement>('[data-slot="badge"]');
          if (chip === null || copy === null || copy === undefined) {
            throw new Error("the marks have no drawn chip or measured badge");
          }
          const look = (badge: HTMLElement) => {
            const style = getComputedStyle(badge);
            const box = badge.getBoundingClientRect();
            return {
              width: box.width,
              height: box.height,
              padding: [
                style.paddingTop,
                style.paddingRight,
                style.paddingBottom,
                style.paddingLeft,
              ].join(" "),
              border: [
                style.borderTopWidth,
                style.borderRightWidth,
                style.borderBottomWidth,
                style.borderLeftWidth,
              ].join(" "),
              fontSize: style.fontSize,
            };
          };
          return { drawn: look(chip), measured: look(copy) };
        });
        if (reading !== null) readings.push({ id: expected.id, ...reading });
      }
      expect(
        readings.length,
        "a failed row is drawn whole at this width",
      ).toBeGreaterThan(0);
      for (const reading of readings) {
        testInfo.annotations.push({
          type: `failed-chip-box ${form.name} ${reading.id}`,
          description: JSON.stringify(reading),
        });
        expect(
          Math.abs(reading.drawn.width - reading.measured.width),
          `${reading.id}: width`,
        ).toBeLessThanOrEqual(0.5);
        expect(reading.drawn.height, `${reading.id}: height`).toBeCloseTo(
          reading.measured.height,
          1,
        );
        expect(reading.drawn.padding, `${reading.id}: padding`).toBe(
          reading.measured.padding,
        );
        expect(reading.drawn.border, `${reading.id}: border`).toBe(
          reading.measured.border,
        );
        expect(reading.drawn.fontSize, `${reading.id}: font size`).toBe(
          reading.measured.fontSize,
        );
      }
    });

    test("the resting words keep their time while it fits, and Replied needs no time to be Replied", async ({
      page,
    }) => {
      for (const id of [IDS.replied, IDS.idle]) {
        const reading = await readMarks(rowOf(page, id));
        expect(reading.word).toBe(id === IDS.replied ? "Replied" : "Idle");
        if (reading.fit === "full") {
          await expect(
            rowOf(page, id).getByTestId("bot-activity-time"),
          ).toHaveText(/^· \S+/);
        }
      }
    });
  });
}

test.describe("a bot row in a 256 wide desktop list, its name focused", () => {
  test.use({
    viewport: { width: 1280, height: 800 },
    colorScheme: "dark",
  });

  test('keeps the activity\'s word whole beside the "…"', async ({
    page,
  }, testInfo) => {
    await page.goto(
      `${fixture("task-panel-bot-row")}?states&theme=dark&col=256`,
    );
    await page.waitForFunction("window.__botRowProbe?.ready === true");
    await expect(rowOf(page, IDS.working)).toBeVisible();
    await page.mouse.move(1, 790);
    await nextFrames(page, 6);

    const failedFits = new Set<string>();
    for (const expected of EXPECTED) {
      const row = rowOf(page, expected.id);
      await row.locator("button").first().focus();
      await nextFrames(page, 2);
      await expect(
        row.getByTestId(`epic-sidebar-more-${expected.id}`),
      ).toBeVisible();
      const reading = await readMarks(row);
      if (expected.failed && reading.fit !== null) failedFits.add(reading.fit);
      expectFold(reading, expected, "256, name focused");
    }
    expect(failedFits.has("glyphs")).toBe(true);
    await rowOf(page, IDS.workingBoth).locator("button").first().focus();
    await nextFrames(page, 2);
    await rowOf(page, IDS.workingBoth).screenshot({
      path: testInfo.outputPath("row-256-name-focused.png"),
    });
  });
});

/** How much of the name is painted and how much it would take. */
interface NameReading {
  readonly text: string;
  readonly painted: number;
  readonly full: number;
  readonly floor: number;
}

/** The first truncating name inside `item`, with the one rem its floor is measured in. */
function readName(item: Locator): Promise<NameReading> {
  return item.evaluate((element) => {
    const name = element.querySelector<HTMLElement>(
      '[data-testid="bot-name-beside-marks"]',
    );
    if (name === null) throw new Error("the row has no name beside its marks");
    const rem = Number.parseFloat(
      getComputedStyle(document.documentElement).fontSize,
    );
    return {
      text: name.textContent,
      painted: name.getBoundingClientRect().width,
      full: name.scrollWidth,
      floor: 6 * rem,
    };
  });
}

/** What each activity reads as on a bot that replied today and was seen before it moved. */
const WORD_OF = {
  working: "Working",
  waiting: "Waiting",
  rest: "Replied",
} as const;

const SURFACE_FORMS = [
  { name: "390", width: 390, height: 844 },
  { name: "360", width: 360, height: 800 },
] as const;

for (const form of SURFACE_FORMS) {
  for (const activity of ["working", "waiting", "rest"] as const) {
    test.describe(`a bot with an approval and a failure, ${activity}, at ${form.name}`, () => {
      test.use({
        viewport: { width: form.width, height: form.height },
        colorScheme: "dark",
      });

      test("on the phone's open-tabs menu its name keeps 6rem and its word is whole", async ({
        page,
      }, testInfo) => {
        await page.goto(
          `${fixture("task-panel-bot-row")}?surface=menu&theme=dark&activity=${activity}`,
        );
        await page.waitForFunction("window.__botRowProbe?.ready === true");
        await page.getByRole("button", { name: "Open tabs" }).click();
        const menu = page.getByTestId("mobile-open-tabs");
        await expect(menu).toBeVisible();
        const item = menu.getByRole("menuitemradio").first();
        await expect(item.getByTestId("bot-state-marks")).toBeVisible();
        await nextFrames(page, 6);

        const name = await readName(item);
        expect(name.text).toBe("Changelog writer");
        expect(
          name.painted,
          "the name keeps its floor, or all it needs",
        ).toBeGreaterThanOrEqual(Math.min(name.floor, name.full) - 1);
        const reading = await readMarks(item);
        expect(reading.word).toBe(WORD_OF[activity]);
        expect(reading.wordCut).toBe(false);
        expect(reading.wordInside).toBe(true);
        expect(reading.partsOutside).toEqual([]);
        if (activity === "working") {
          await page.screenshot({
            path: testInfo.outputPath(`menu-${form.name}.png`),
          });
        }
      });

      test("on the task's hover card in the drawer its name keeps 6rem and its word is whole", async ({
        page,
      }, testInfo) => {
        await page.goto(
          `${fixture("task-panel-bot-row")}?surface=card&theme=dark&drawer=1&col=${String(drawerWidth(form.width))}&activity=${activity}`,
        );
        await page.waitForFunction("window.__botRowProbe?.ready === true");
        const item = page.getByTestId("task-hover-card-bot");
        await expect(item).toBeVisible();
        await expect(item.getByTestId("bot-state-marks")).toBeVisible();
        await nextFrames(page, 6);

        const name = await readName(item);
        expect(name.text).toBe("Changelog writer");
        expect(
          name.painted,
          "the name keeps its floor, or all it needs",
        ).toBeGreaterThanOrEqual(Math.min(name.floor, name.full) - 1);
        const reading = await readMarks(item);
        expect(reading.word).toBe(WORD_OF[activity]);
        expect(reading.wordCut).toBe(false);
        expect(reading.wordInside).toBe(true);
        expect(reading.partsOutside).toEqual([]);
        if (activity === "working") {
          await page.screenshot({
            path: testInfo.outputPath(`card-${form.name}.png`),
          });
        }
      });
    });
  }
}

/** A short name's line: what it takes, what the marks have, and what they need. */
interface LineGeometry {
  readonly text: string;
  readonly painted: number;
  readonly natural: number;
  readonly floor: number;
  /** The room the marks have once the name takes only its own width. */
  readonly available: number;
  /** The width of the marks drawn whole, read from their hidden copy. */
  readonly full: number;
  readonly fit: string | null;
}

/**
 * The line `item` draws, measured: its width less the parts in its flow that
 * are neither the name nor the marks, less the name's own full width and the
 * gaps, is what the marks have; their hidden copy says what they need whole.
 */
function readLine(item: Locator): Promise<LineGeometry> {
  return item.evaluate((element) => {
    const name = element.querySelector<HTMLElement>(
      '[data-testid="bot-name-beside-marks"]',
    );
    const marks = element.querySelector<HTMLElement>(
      '[data-testid="bot-state-marks"]',
    );
    const line = marks?.parentElement;
    if (
      name === null ||
      marks === null ||
      line === null ||
      line === undefined
    ) {
      throw new Error("the row has no name and marks on one line");
    }
    const style = getComputedStyle(line);
    const gap = Number.parseFloat(style.columnGap) || 0;
    const inFlow = Array.from(line.children).filter(
      (part) => getComputedStyle(part).position !== "absolute",
    );
    const inner =
      line.clientWidth -
      Number.parseFloat(style.paddingLeft) -
      Number.parseFloat(style.paddingRight);
    const others = inFlow
      .filter((part) => part !== name && part !== marks)
      .reduce((sum, part) => sum + part.getBoundingClientRect().width, 0);
    const copy = marks.querySelector<HTMLElement>("[inert]")?.children.item(0);
    const rem = Number.parseFloat(
      getComputedStyle(document.documentElement).fontSize,
    );
    return {
      text: name.textContent,
      painted: name.getBoundingClientRect().width,
      natural: name.scrollWidth,
      floor: 6 * rem,
      available: inner - others - name.scrollWidth - gap * (inFlow.length - 1),
      full: copy instanceof HTMLElement ? copy.offsetWidth : 0,
      fit: marks.getAttribute("data-marks-fit"),
    };
  });
}

for (const form of SURFACE_FORMS) {
  for (const activity of ["working", "rest"] as const) {
    test.describe(`a bot titled "A" with an approval and a failure, ${activity}, at ${form.name}`, () => {
      test.use({
        viewport: { width: form.width, height: form.height },
        colorScheme: "dark",
      });

      async function expectShortNameLine(item: Locator): Promise<void> {
        await expect(item.getByTestId("bot-state-marks")).toBeVisible();
        await nextFrames(item.page(), 6);
        const line = await readLine(item);
        expect(line.text).toBe("A");
        // It takes its own width, nowhere near the 6rem a long name keeps.
        expect(line.painted).toBeLessThanOrEqual(line.natural + 2);
        expect(line.painted).toBeLessThan(line.floor / 2);
        expect(line.full, "the marks' whole line was measured").toBeGreaterThan(
          0,
        );
        // Where the whole line fits the room the name leaves, nothing folds.
        if (form.name === "390") {
          expect(
            line.available,
            "the whole marks fit beside a one-letter name at 390",
          ).toBeGreaterThanOrEqual(line.full);
        }
        if (line.available >= line.full + 1) {
          expect(line.fit, "the marks keep every word").toBe("full");
        }
      }

      test("on the task's hover card the name takes its own width and the marks stay whole where they fit", async ({
        page,
      }, testInfo) => {
        await page.goto(
          `${fixture("task-panel-bot-row")}?surface=card&theme=dark&drawer=1&title=A&col=${String(drawerWidth(form.width))}&activity=${activity}`,
        );
        await page.waitForFunction("window.__botRowProbe?.ready === true");
        await expectShortNameLine(page.getByTestId("task-hover-card-bot"));
        await page.screenshot({
          path: testInfo.outputPath(
            `card-short-name-${activity}-${form.name}.png`,
          ),
        });
      });

      test("on the phone's open-tabs menu the name takes its own width and the marks stay whole where they fit", async ({
        page,
      }, testInfo) => {
        await page.goto(
          `${fixture("task-panel-bot-row")}?surface=menu&theme=dark&title=A&activity=${activity}`,
        );
        await page.waitForFunction("window.__botRowProbe?.ready === true");
        await page.getByRole("button", { name: "Open tabs" }).click();
        const menu = page.getByTestId("mobile-open-tabs");
        await expect(menu).toBeVisible();
        await expectShortNameLine(menu.getByRole("menuitemradio").first());
        await page.screenshot({
          path: testInfo.outputPath(
            `menu-short-name-${activity}-${form.name}.png`,
          ),
        });
      });
    });
  }
}

/** A bot's name beside its marks: what is painted, the floor it carries, what its text takes. */
interface NameBox {
  readonly text: string;
  readonly painted: number;
  /** The inline `min-width` the name carries, in px; 0 when it carries none. */
  readonly minWidth: number;
  /** Its `scrollWidth` with no floor on it: the layout width of its text. */
  readonly natural: number;
  readonly floor: number;
  readonly fit: string | null;
}

function readNameBox(item: Locator): Promise<NameBox> {
  return item.evaluate((element) => {
    const name = element.querySelector<HTMLElement>(
      '[data-testid="bot-name-beside-marks"]',
    );
    const marks = element.querySelector('[data-testid="bot-state-marks"]');
    if (name === null || marks === null) throw new Error("no name and marks");
    const rem = Number.parseFloat(
      getComputedStyle(document.documentElement).fontSize,
    );
    const carried = name.style.minWidth;
    const painted = name.getBoundingClientRect().width;
    // Read with its floor lifted and put back at once, before any paint.
    name.style.minWidth = "";
    const natural = name.scrollWidth;
    name.style.minWidth = carried;
    return {
      text: name.textContent,
      painted,
      minWidth: Number.parseFloat(carried) || 0,
      natural,
      floor: 6 * rem,
      fit: marks.getAttribute("data-marks-fit"),
    };
  });
}

const LONG_TITLE = "Quarterly changelog and release notes writer";

/** The bot is retitled in the task's store while its card or menu is drawn. */
function rename(page: Page, title: string): Promise<unknown> {
  return page.evaluate(
    `window.__botRowProbe.renameSurfaceBot(${JSON.stringify(title)})`,
  );
}

interface Surface {
  readonly name: string;
  readonly query: string;
  readonly open: (page: Page) => Promise<Locator>;
}

const SURFACES: ReadonlyArray<Surface> = [
  {
    name: "hover card",
    query: `surface=card&drawer=1&col=${String(drawerWidth(390))}`,
    open: (page) => Promise.resolve(page.getByTestId("task-hover-card-bot")),
  },
  {
    name: "phone menu",
    query: "surface=menu",
    open: async (page) => {
      await page.getByRole("button", { name: "Open tabs" }).click();
      const menu = page.getByTestId("mobile-open-tabs");
      await expect(menu).toBeVisible();
      // Its opening scale has finished, so what is read is unscaled.
      await page.evaluate(() =>
        Promise.all(document.getAnimations().map((a) => a.finished)),
      );
      return menu.getByRole("menuitemradio").first();
    },
  },
];

/** Lets the web fonts finish loading, then a few frames for the name to be read again. */
async function settleFonts(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await nextFrames(page, 6);
}

/** Mounts the surface with `title` and reads its name's box once fonts are loaded and it is laid out. */
async function mount(page: Page, surface: Surface, title: string) {
  await page.goto(
    `${fixture("task-panel-bot-row")}?${surface.query}&theme=dark&activity=rest&title=${encodeURIComponent(title)}`,
  );
  await page.waitForFunction("window.__botRowProbe?.ready === true");
  // The app font is loaded before the row is drawn: a row's floor is read once,
  // when it first renders, so a row drawn in the fallback font keeps its width.
  await page.evaluate(async () => {
    await document.fonts.load('400 14px "Figtree Variable"');
    await document.fonts.load('500 14px "Figtree Variable"');
    await document.fonts.ready;
  });
  const item = await surface.open(page);
  await expect(item.getByTestId("bot-state-marks")).toBeVisible();
  await settleFonts(page);
  return item;
}

/** `scrollWidth` is an integer, and a different x can round it differently. */
function expectWithinOnePixel(actual: number, expected: number, why: string) {
  expect(Math.abs(actual - expected), why).toBeLessThanOrEqual(1);
}

/** A renamed row's floor is min(6rem, its own text), whatever it carried before. */
function expectOwnFloor(box: NameBox): void {
  expectWithinOnePixel(
    box.minWidth,
    Math.min(box.floor, box.natural),
    "min(6rem, its own text)",
  );
  if (box.natural < box.floor) {
    expect(box.minWidth, "a short name carries no 6rem floor").toBeLessThan(
      box.floor,
    );
  }
}

/**
 * A fresh row is compared with only on the phone menu. Not asserted on the
 * hover card: that a renamed row's floor equals a freshly opened card row's.
 * A fresh card row reads its floor before the card has settled and keeps it
 * (a known product limit), so it is no reference there.
 */
function holdsFreshFloor(surface: Surface): boolean {
  return surface.name === "phone menu";
}

/**
 * After a rename the marks are still drawn whole and in bounds: the word is
 * not cut, nothing is drawn past the marks or the row, and they fold only
 * when the room the name leaves is less than their whole line needs.
 */
async function expectMarksInBounds(item: Locator, at: string): Promise<void> {
  const marks = await readMarks(item);
  expect(marks.wordCut, `${at}: the word is not cut`).toBe(false);
  expect(marks.wordInside, `${at}: the word is inside its marks`).toBe(true);
  expect(marks.partsOutside, `${at}: nothing drawn past the marks`).toEqual([]);
  expect(marks.marksInsideRow, `${at}: the marks end inside the row`).toBe(
    true,
  );
  expect(marks.rowScrolls, `${at}: the row does not scroll sideways`).toBe(
    false,
  );
  const line = await readLine(item);
  expect(
    line.full,
    `${at}: the marks' whole line was measured`,
  ).toBeGreaterThan(0);
  expect(line.fit, `${at}: one reading of the fold`).toBe(marks.fit);
  if (line.available >= line.full + 1) {
    expect(line.fit, `${at}: whole where the whole line fits`).toBe("full");
  }
}

/** What a row freshly drawn with `title` gets, read on a page of its own. */
async function freshNameBox(
  page: Page,
  surface: Surface,
  title: string,
): Promise<NameBox> {
  const other = await page.context().newPage();
  try {
    await other.setViewportSize({ width: 390, height: 844 });
    await other.emulateMedia({ colorScheme: "dark" });
    return await readNameBox(await mount(other, surface, title));
  } finally {
    await other.close();
  }
}

test.describe("a bot renamed while its card or menu is drawn, at 390", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    colorScheme: "dark",
  });

  for (const surface of SURFACES) {
    test(`on the ${surface.name}, a long name renamed to "A" drops its 6rem floor and the marks keep their words`, async ({
      page,
    }) => {
      const item = await mount(page, surface, LONG_TITLE);
      const before = await readNameBox(item);
      expect(before.text).toBe(LONG_TITLE);
      expect(
        before.minWidth,
        "a long name carries the floor",
      ).toBeGreaterThanOrEqual(before.floor - 1);

      await rename(page, "A");

      await expect.poll(async () => (await readNameBox(item)).text).toBe("A");
      await nextFrames(page, 6);
      const after = await readNameBox(item);
      expect(after.painted).toBeLessThanOrEqual(after.natural + 2);
      expect(after.painted).toBeLessThan(after.floor / 2);
      expectOwnFloor(after);
      expect(after.fit, "the marks keep every word").toBe("full");
      await expectMarksInBounds(item, `${surface.name}, "A"`);
      if (holdsFreshFloor(surface)) {
        const fresh = await freshNameBox(page, surface, "A");
        expectWithinOnePixel(after.minWidth, fresh.minWidth, "a fresh row's");
        expect(after.fit).toBe(fresh.fit);
      }
    });

    test(`on the ${surface.name}, "A" renamed to a long title gets the 6rem floor again`, async ({
      page,
    }) => {
      const item = await mount(page, surface, "A");
      const before = await readNameBox(item);
      expect(before.text).toBe("A");
      expect(before.minWidth).toBeLessThanOrEqual(before.natural + 1);

      await rename(page, LONG_TITLE);

      await expect
        .poll(async () => (await readNameBox(item)).text)
        .toBe(LONG_TITLE);
      await nextFrames(page, 6);
      const after = await readNameBox(item);
      expect(after.minWidth, "the floor is back").toBeGreaterThanOrEqual(
        after.floor - 1,
      );
      expect(after.minWidth).toBeLessThanOrEqual(after.floor + 1);
      if (holdsFreshFloor(surface)) {
        const fresh = await freshNameBox(page, surface, LONG_TITLE);
        expectWithinOnePixel(after.minWidth, fresh.minWidth, "a fresh row's");
      }
      expect(after.painted).toBeGreaterThanOrEqual(after.floor - 1);
      await expectMarksInBounds(item, `${surface.name}, long title`);
    });

    // Titles on both sides of the 6rem boundary: a row renamed from a long
    // title to one is read for its own text, and as a fresh row is on the menu.
    for (const title of ["A", "Changelog", "Changelog writer"]) {
      test(`on the ${surface.name}, a row renamed from a long title to "${title}" reads for its own text`, async ({
        page,
      }) => {
        const item = await mount(page, surface, LONG_TITLE);
        await rename(page, title);
        await expect
          .poll(async () => (await readNameBox(item)).text)
          .toBe(title);
        await nextFrames(page, 6);
        const renamed = await readNameBox(item);
        expectOwnFloor(renamed);
        await expectMarksInBounds(item, `${surface.name}, "${title}"`);
        if (holdsFreshFloor(surface)) {
          const fresh = await freshNameBox(page, surface, title);
          expectWithinOnePixel(
            renamed.minWidth,
            fresh.minWidth,
            "a fresh row's",
          );
          expect(renamed.fit, "the same fold").toBe(fresh.fit);
          expectWithinOnePixel(renamed.natural, fresh.natural, "the same text");
        }
      });
    }
  }

  test("on the phone menu, a time too wide for the line folds first, on a fresh row and on a renamed one", async ({
    page,
  }) => {
    const menu = SURFACES.find((surface) => surface.name === "phone menu");
    if (menu === undefined) throw new Error("no phone menu surface");
    await page.context().clock.setSystemTime(TIME_TOO_WIDE);
    const item = await mount(page, menu, "A");
    const line = await readLine(item);
    expect(line.available).toBeLessThan(line.full);
    expect(line.fit).toBe("no-time");
    await expectMarksInBounds(item, "12:47 AM");

    const renamed = await mount(page, menu, LONG_TITLE);
    await rename(page, "A");
    await expect.poll(async () => (await readNameBox(renamed)).text).toBe("A");
    await nextFrames(page, 6);
    expect((await readNameBox(renamed)).fit).toBe("no-time");
  });

  test("on the phone menu, once it has opened, the floor is read at full scale", async ({
    page,
  }) => {
    const menu = SURFACES.find((surface) => surface.name === "phone menu");
    if (menu === undefined) throw new Error("no phone menu surface");
    for (const title of [LONG_TITLE, "Changelog"]) {
      const item = await mount(page, menu, title);
      const name = await readNameBox(item);
      // min(6rem, its unscaled width), not 0.95 of it as the opening scale gives.
      expect(name.minWidth, title).toBeCloseTo(
        Math.min(name.floor, name.natural),
        0,
      );
    }
  });
});

test("bolds only bot and thread names with unread replies", async ({
  page,
}) => {
  await page.goto(`${fixture("bots-panel-list")}?unread=1`);
  await page.waitForFunction(() => window.__botsPanelProbe?.ready === true);
  await nextFrames(page, 6);
  const botRow = page.locator('[data-sidebar-node-id="wp-docs-bot"]');
  const releaseRow = page.locator('[data-sidebar-node-id="wp-release-bot"]');
  const bot = botRow.getByRole("button", { name: /Docs writer.*unread/ });
  const release = releaseRow.getByRole("button", {
    name: "Release helper",
    exact: true,
  });
  const thread = page.locator('[data-sidebar-node-id="wp-thread"]');
  await expect(bot).toHaveCSS("font-weight", "700");
  await expect(thread).toHaveCSS("font-weight", "700");
  await expect(release).toHaveCSS("font-weight", "400");
  await expect(botRow.getByTestId("side-tab-failed-chip")).toBeVisible();
});
