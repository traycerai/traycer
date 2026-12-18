import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// A Tasks-list row holds up to three marks together, left to right: the agent
// meter, the Needs you label, the Failed label, and its time only when none
// shows. In real Chrome: nothing is clipped at the desktop's 1280 and in a
// list only 192 wide, where the labels fold to their glyphs, the meter is
// never cut and the name keeps a readable floor.
//
// The fixture is the real strip's task list with one task for each
// combination (`?tasks=marks`). Pictures: dark, at 1280, are attached;
// TASK_LIST_ROW_MARKS_SHOTS_DIR=<dir> also writes them into <dir>.

const SHOTS_DIR = process.env.TASK_LIST_ROW_MARKS_SHOTS_DIR;
const ROWS = [
  "turn",
  "background",
  "both",
  "many",
  "needs",
  "failed",
  "meter",
  "everything",
  "quiet",
] as const;
type RowId = (typeof ROWS)[number];
/** What each row holds, left to right. */
const MARKS: Readonly<Record<RowId, ReadonlyArray<string>>> = {
  turn: ["meter"],
  background: ["meter"],
  both: ["meter"],
  many: ["meter"],
  needs: ["needs-you"],
  failed: ["failed"],
  meter: ["meter", "needs-you"],
  everything: ["meter", "needs-you", "failed"],
  quiet: [],
};
const PIPS: Readonly<Record<RowId, ReadonlyArray<string>>> = {
  turn: ["turn"],
  background: ["background"],
  both: ["turn", "background", "background"],
  many: ["turn", "turn", "turn", "background"],
  needs: [],
  failed: [],
  meter: ["turn"],
  everything: ["turn", "turn", "background"],
  quiet: [],
};

/** A strip form the task list is measured at. */
interface Form {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  /** The strip's width. */
  readonly list: number;
}

async function openList(page: Page, form: Form, query: string): Promise<void> {
  await page.goto(`${fixture("side-tab-strip")}?edge=left&tasks=marks${query}`);
  await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
  await page.evaluate(
    `window.__sideTabStripProbe.setWidth(${String(form.list)})`,
  );
  await expect(page.getByTestId("tab-epic-fixture-quiet")).toBeVisible();
  await page.mouse.move(1, form.height - 10);
  await nextFrames(page, 6);
}

/** The rows `?names=1` adds, which carry Needs you and Failed. */
type NamedRowId = "ab" | "renamed" | "untouched";

function rowOf(page: Page, id: RowId | NamedRowId): Locator {
  return page.locator("[data-task-list-row]").filter({
    has: page.getByTestId(`tab-epic-fixture-${id}`),
  });
}

interface Reading {
  readonly parts: ReadonlyArray<string>;
  readonly pips: ReadonlyArray<string>;
  readonly more: string | null;
  readonly fit: string | null;
  /** Every drawn part lies inside the row and inside the marks' box. */
  readonly clipped: ReadonlyArray<string>;
  readonly markBoxCut: boolean;
  readonly nameWidth: number;
  readonly nameNatural: number;
  /** The name's right edge and the marks' left edge, or `null` with no marks. */
  readonly nameRight: number;
  readonly marksLeft: number | null;
  /** The right edge of the last drawn part, and of the marks' box. */
  readonly partsRight: number | null;
  readonly markRight: number | null;
  /** The left edge of the first drawn part, and of the marks' box. */
  readonly partsLeft: number | null;
  readonly markLeft: number | null;
  /** What the marks need drawn in full, and the gap a cut name may leave before them. */
  readonly fullMarks: number | null;
  readonly gapAllowance: number;
  readonly hasTime: boolean;
  readonly foldedWordsKept: boolean;
  readonly chips: number;
  readonly glyphs: number;
}

function read(row: Locator): Promise<Reading> {
  // Self-contained: it runs in the page, so its helpers sit inside it.
  return row.evaluate((rowElement) => {
    const drawn = (root: Element, selector: string): HTMLElement[] =>
      Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
        (part) => part.closest("[inert]") === null,
      );
    const pxOf = (value: string): number => Number.parseFloat(value);
    const nameReading = (marks: Element | null) => {
      const name = rowElement.querySelector<HTMLElement>(
        '[data-testid="task-list-row-name"]',
      );
      const text = name?.querySelector<HTMLElement>(".header-tab-title-text");
      return {
        nameWidth: name?.getBoundingClientRect().width ?? 0,
        nameNatural: text?.scrollWidth ?? 0,
        nameRight: name?.getBoundingClientRect().right ?? 0,
        marksLeft: marks?.getBoundingClientRect().left ?? null,
        hasTime: /\b\d+[smhd]\b|\bnow\b/.test(rowElement.textContent),
      };
    };
    const fullMarksOf = (marks: Element): number => {
      const meter = drawn(marks, '[data-testid="side-tab-meter"]').at(0);
      const line = marks.querySelector("[inert]")?.firstElementChild;
      return (
        (meter === undefined ? 0 : meter.offsetWidth + 6) +
        (line instanceof HTMLElement ? line.offsetWidth : 0)
      );
    };
    const gapAllowance = (): number => {
      const frame = rowElement.querySelector('[role="tab"]') ?? rowElement;
      const opener =
        rowElement.querySelector('[data-testid="task-list-row-card-opener"]') ??
        rowElement;
      return (
        pxOf(getComputedStyle(frame).columnGap) +
        pxOf(getComputedStyle(opener).paddingLeft)
      );
    };
    const outside = (box: DOMRect, ...bounds: DOMRect[]): boolean =>
      bounds.some(
        (bound) => box.left < bound.left - 0.5 || box.right > bound.right + 0.5,
      );
    const partsReading = (marks: HTMLElement) => {
      const tags: Array<[string, string]> = [
        ["meter", '[data-testid="side-tab-meter"]'],
        ["needs-you", '[data-testid="task-row-needs-you-label"]'],
        ["failed", '[data-testid="side-tab-failed-chip"]'],
        ["failed", '[data-testid="task-row-failed-glyph"]'],
      ];
      const markBox = marks.getBoundingClientRect();
      const rowBox = rowElement.getBoundingClientRect();
      const found: Array<{ readonly name: string; readonly left: number }> = [];
      const clipped: string[] = [];
      let right = Number.NEGATIVE_INFINITY;
      for (const [label, selector] of tags) {
        for (const part of drawn(marks, selector)) {
          const box = part.getBoundingClientRect();
          found.push({ name: label, left: box.left });
          right = Math.max(right, box.right);
          if (outside(box, markBox, rowBox)) clipped.push(label);
        }
      }
      found.sort((a, b) => a.left - b.left);
      return {
        parts: found.map((part) => part.name),
        partsLeft: found.at(0)?.left ?? null,
        partsRight: found.length === 0 ? null : right,
        clipped,
      };
    };
    const wordsKept = (marks: HTMLElement): boolean => {
      if (marks.getAttribute("data-marks-fit") !== "glyphs") return true;
      const needs = drawn(marks, '[data-testid="task-row-needs-you-label"]').at(
        0,
      );
      const glyph = drawn(marks, '[data-testid="task-row-failed-glyph"]').at(0);
      const needsKept =
        needs === undefined ||
        (needs.textContent.includes("Needs you") &&
          Array.from(needs.querySelectorAll("span")).every(
            (part) =>
              part.textContent !== "Needs you" ||
              part.classList.contains("sr-only"),
          ));
      return (
        needsKept &&
        (glyph === undefined || glyph.textContent.includes("Failed"))
      );
    };
    const marks = rowElement.querySelector('[data-testid="task-row-marks"]');
    const base = nameReading(marks);
    if (!(marks instanceof HTMLElement)) {
      return {
        ...base,
        parts: [],
        partsRight: null,
        markRight: null,
        partsLeft: null,
        markLeft: null,
        fullMarks: null,
        gapAllowance: 0,
        pips: [],
        more: null,
        fit: null,
        clipped: [],
        markBoxCut: false,
        foldedWordsKept: true,
        chips: 0,
        glyphs: 0,
      };
    }
    const markBox = marks.getBoundingClientRect();
    return {
      ...base,
      ...partsReading(marks),
      markRight: markBox.right,
      markLeft: markBox.left,
      fullMarks: fullMarksOf(marks),
      gapAllowance: gapAllowance(),
      pips: drawn(marks, "[data-pip]").map(
        (pip) => pip.getAttribute("data-pip") ?? "",
      ),
      more:
        drawn(marks, '[data-testid="side-tab-meter-more"]').at(0)
          ?.textContent ?? null,
      fit: marks.getAttribute("data-marks-fit"),
      markBoxCut: marks.scrollWidth > marks.clientWidth + 1,
      foldedWordsKept: wordsKept(marks),
      chips: drawn(marks, '[data-testid="side-tab-failed-chip"]').length,
      glyphs: drawn(marks, '[data-testid="task-row-failed-glyph"]').length,
    };
  });
}

const DESKTOP: Form = { name: "1280", width: 1280, height: 800, list: 256 };
/** The strip's default width. */
const DEFAULT: Form = {
  name: "1280-240",
  width: 1280,
  height: 800,
  list: 240,
};
const FORMS: ReadonlyArray<Form> = [
  DESKTOP,
  { name: "192", width: 1280, height: 800, list: 192 },
];

/** A row that has a label, which folds before its name narrows past its floor. */
function hasLabel(id: RowId): boolean {
  return MARKS[id].some((part) => part !== "meter");
}

for (const form of FORMS) {
  test.describe(`task rows' marks at ${form.name}`, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      deviceScaleFactor: 1,
    });

    test.beforeEach(async ({ page }) => {
      await openList(page, form, "");
    });

    test("each row holds its marks in order, with its dots, and nothing is clipped", async ({
      page,
    }) => {
      for (const id of ROWS) {
        const reading = await read(rowOf(page, id));
        expect.soft(reading.parts, `${id}: its marks`).toEqual(MARKS[id]);
        expect.soft(reading.pips, `${id}: its dots`).toEqual(PIPS[id]);
        expect
          .soft(reading.clipped, `${id}: parts outside the row`)
          .toEqual([]);
        expect.soft(reading.markBoxCut, `${id}: the marks cut`).toBe(false);
        if (MARKS[id].length > 0) {
          expect
            .soft(reading.hasTime, `${id}: a time beside its marks`)
            .toBe(false);
        }
        expect
          .soft(reading.foldedWordsKept, `${id}: folded words kept`)
          .toBe(true);
      }
      expect((await read(rowOf(page, "many"))).more).toBe("+2");
    });

    test(
      form.name === "192"
        ? "a name under its floor sits only beside folded labels, and nothing overlaps it"
        : "a row with a label keeps its name's floor beside it",
      async ({ page }) => {
        for (const id of ROWS.filter(hasLabel)) {
          const reading = await read(rowOf(page, id));
          const floor = Math.min(96, reading.nameNatural);
          const under = reading.nameWidth < floor - 1;
          if (form.name === "192") {
            // The floor gives way only after the labels have folded.
            expect
              .soft(
                under && reading.fit !== "glyphs",
                `${id}: the name is ${String(reading.nameWidth)} wide beside ${String(reading.fit)} labels`,
              )
              .toBe(false);
          } else {
            expect
              .soft(
                reading.nameWidth,
                `${id}: the name is ${String(reading.nameWidth)} wide`,
              )
              .toBeGreaterThanOrEqual(floor - 1);
          }
        }
      },
    );

    test("the marks never overlap the name", async ({ page }) => {
      for (const id of ROWS) {
        const reading = await read(rowOf(page, id));
        if (reading.marksLeft === null) continue;
        expect
          .soft(
            reading.marksLeft,
            `${id}: the marks start at ${String(reading.marksLeft)}, the name ends at ${String(reading.nameRight)}`,
          )
          .toBeGreaterThanOrEqual(reading.nameRight - 0.5);
      }
    });

    if (form.name === "1280") {
      test("the labels are drawn in full, but on the selected row with all three, which folds beside its panel toggle", async ({
        page,
      }) => {
        for (const id of ROWS.filter(hasLabel)) {
          const reading = await read(rowOf(page, id));
          const folds = id === "everything";
          expect
            .soft(reading.fit, `${id}: its fit`)
            .toBe(folds ? "glyphs" : "full");
          expect
            .soft(reading.chips, `${id}: the Failed chip`)
            .toBe(MARKS[id].includes("failed") && !folds ? 1 : 0);
        }
      });
    }

    if (form.name === "192") {
      test("the row with all three folds its labels to their glyphs, keeping their words unseen, and its meter stays whole", async ({
        page,
      }) => {
        const reading = await read(rowOf(page, "everything"));
        expect.soft(reading.fit, "its fit").toBe("glyphs");
        expect.soft(reading.chips, "the Failed chip").toBe(0);
        expect.soft(reading.glyphs, "the failure glyph").toBe(1);
        expect.soft(reading.pips, "its dots").toEqual(PIPS.everything);
      });
    }
  });
}

/** Where a row's people icon sits: inside its name's box, after the text, clear of the marks. */
interface PeopleReading {
  readonly drawn: boolean;
  readonly iconLeft: number;
  readonly iconRight: number;
  readonly textRight: number;
  readonly nameRight: number;
  readonly rowLeft: number;
  readonly rowRight: number;
  /** The marks' left edge, or `null` with no marks. */
  readonly marksLeft: number | null;
}

function readPeople(row: Locator): Promise<PeopleReading> {
  return row.evaluate((rowElement) => {
    const box = (selector: string): DOMRect | null =>
      rowElement.querySelector(selector)?.getBoundingClientRect() ?? null;
    const icon = box('[data-testid="task-list-row-people"]');
    const name = box('[data-testid="task-list-row-name"]');
    const text = box(
      '[data-testid="task-list-row-name"] .header-tab-title-text',
    );
    const marks = box('[data-testid="task-row-marks"]');
    const rowBox = rowElement.getBoundingClientRect();
    return {
      drawn: icon !== null,
      iconLeft: icon?.left ?? 0,
      iconRight: icon?.right ?? 0,
      textRight: text?.right ?? 0,
      nameRight: name?.right ?? 0,
      rowLeft: rowBox.left,
      rowRight: rowBox.right,
      marksLeft: marks?.left ?? null,
    };
  });
}

// A team's or shared task draws the people icon after its name (`?viewer=1`
// lists every row that way). It sits in the name's box, so the name gives up
// its text before the icon, and the marks beside it still fit the row.
for (const form of FORMS) {
  test.describe(`task rows beside the people icon at ${form.name}`, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      deviceScaleFactor: 1,
    });

    test.beforeEach(async ({ page }) => {
      await openList(page, form, "&viewer=1");
      await expect(
        rowOf(page, "quiet").getByTestId("task-list-row-people"),
      ).toBeVisible();
    });

    test("every row keeps its marks inside it and its icon whole, after the name and clear of the marks", async ({
      page,
    }) => {
      for (const id of ROWS) {
        const row = rowOf(page, id);
        const reading = await read(row);
        expect.soft(reading.parts, `${id}: its marks`).toEqual(MARKS[id]);
        expect
          .soft(reading.clipped, `${id}: parts outside the row`)
          .toEqual([]);
        expect.soft(reading.markBoxCut, `${id}: the marks cut`).toBe(false);
        const people = await readPeople(row);
        expect.soft(people.drawn, `${id}: the people icon`).toBe(true);
        expect
          .soft(people.iconLeft, `${id}: the icon's left edge in the row`)
          .toBeGreaterThanOrEqual(people.rowLeft - 0.5);
        expect
          .soft(people.iconRight, `${id}: the icon's right edge in the row`)
          .toBeLessThanOrEqual(people.rowRight + 0.5);
        expect
          .soft(people.iconRight, `${id}: the icon inside the name's box`)
          .toBeLessThanOrEqual(people.nameRight + 0.5);
        expect
          .soft(people.textRight, `${id}: the name's text ends before the icon`)
          .toBeLessThanOrEqual(people.iconLeft + 0.5);
        if (people.marksLeft !== null) {
          expect
            .soft(people.iconRight, `${id}: the icon ends before the marks`)
            .toBeLessThanOrEqual(people.marksLeft + 0.5);
        }
      }
    });

    test("the selected row with all three marks folds its labels beside the icon, keeping its meter whole", async ({
      page,
    }) => {
      const row = rowOf(page, "everything");
      const reading = await read(row);
      expect.soft(reading.fit, "its fit").toBe("glyphs");
      expect.soft(reading.chips, "the Failed chip").toBe(0);
      expect.soft(reading.glyphs, "the failure glyph").toBe(1);
      expect.soft(reading.pips, "its dots").toEqual(PIPS.everything);
      expect((await readPeople(row)).drawn).toBe(true);
    });
  });
}

test.describe("a list that is widened or narrowed after its labels folded", () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  const setWidth = (page: Page, width: number): Promise<unknown> =>
    page.evaluate(`window.__sideTabStripProbe.setWidth(${String(width)})`);

  test("unfolds in full when the list widens, and folds again when it narrows", async ({
    page,
  }) => {
    await openList(page, { ...DESKTOP, list: 192 }, "");
    const row = rowOf(page, "everything");
    await expect.poll(async () => (await read(row)).fit).toBe("glyphs");

    await setWidth(page, 400);
    await expect.poll(async () => (await read(row)).fit).toBe("full");
    const wide = await read(row);
    expect(wide.chips, "the Failed chip").toBe(1);
    expect(wide.glyphs, "the failure glyph").toBe(0);
    await expect(
      row.getByTestId("task-row-needs-you-label").getByText("Needs you"),
    ).toBeVisible();
    expect(wide.clipped).toEqual([]);

    await setWidth(page, 192);
    await expect.poll(async () => (await read(row)).fit).toBe("glyphs");
    const narrow = await read(row);
    expect(narrow.chips, "the Failed chip").toBe(0);
    expect(narrow.glyphs, "the failure glyph").toBe(1);
    expect(narrow.clipped).toEqual([]);
  });
});

for (const form of [DESKTOP, { ...DESKTOP, name: "192", list: 192 }]) {
  test.describe(`folded labels at ${form.name}`, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      deviceScaleFactor: 1,
    });

    test("fold only once the name is at its floor, and sit at the marks' trailing edge", async ({
      page,
    }) => {
      await openList(page, form, "");
      let folded = 0;
      for (const id of ROWS.filter(hasLabel)) {
        const reading = await read(rowOf(page, id));
        if (reading.fit !== "glyphs") continue;
        folded += 1;
        // The labels fold only when the full marks would not fit even if the
        // name gave up everything above its floor.
        const floor = Math.min(96, reading.nameNatural);
        const room =
          Math.max(0, reading.nameWidth - floor) +
          ((reading.markRight ?? 0) - (reading.markLeft ?? 0));
        expect
          .soft(
            room,
            `${id}: folded though ${String(room)}px is free beside a name of ${String(reading.nameWidth)}, the full marks needing ${String(reading.fullMarks)}`,
          )
          .toBeLessThanOrEqual((reading.fullMarks ?? 0) + 1);
        expect
          .soft(
            reading.markRight === null || reading.partsRight === null
              ? 0
              : reading.markRight - reading.partsRight,
            `${id}: the gap inside the marks' box, after its last mark`,
          )
          .toBeLessThanOrEqual(1);
        // No empty room inside the box, and none between the name and the
        // marks unless the name shows its whole text.
        const insideGap =
          reading.partsLeft === null || reading.markLeft === null
            ? 0
            : reading.partsLeft - reading.markLeft;
        expect
          .soft(
            insideGap,
            `${id}: the empty room inside the marks' box, before its first mark`,
          )
          .toBeLessThanOrEqual(1);
        const nameGap =
          reading.partsLeft === null
            ? 0
            : reading.partsLeft - reading.nameRight;
        const wholeName = reading.nameWidth >= reading.nameNatural - 1;
        expect
          .soft(
            nameGap <= reading.gapAllowance + 1 || wholeName,
            `${id}: ${String(nameGap)}px between a cut name and its marks`,
          )
          .toBe(true);
      }
      // Each form of the list folds its selected all-three row.
      expect(folded, "rows folded").toBeGreaterThan(0);
    });
  });
}

for (const form of [DESKTOP, DEFAULT]) {
  test.describe(`task rows in dark at ${form.name}`, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      colorScheme: "dark",
      deviceScaleFactor: 1,
    });

    test("the list of every combination is drawn dark", async ({
      page,
    }, testInfo) => {
      await openList(page, form, "&theme=dark");
      expect(
        await page.evaluate(() =>
          document.documentElement.classList.contains("dark"),
        ),
        "the page is drawn dark",
      ).toBe(true);
      for (const id of ROWS) {
        await expect(rowOf(page, id)).toBeVisible();
      }
      const shot = await page.screenshot();
      await testInfo.attach(`task-rows-dark-${form.name}`, {
        body: shot,
        contentType: "image/png",
      });
      if (SHOTS_DIR !== undefined) {
        await mkdir(SHOTS_DIR, { recursive: true });
        await writeFile(
          path.join(SHOTS_DIR, `task-rows-dark-${form.name}.png`),
          shot,
        );
      }
    });
  });
}

/** A name's own floor: at most 6rem, and the text's width when that is less. */
const FLOOR = 96;

interface NameReading {
  readonly fit: string | null;
  /** The name's slot, and its flex basis (the floor it keeps). */
  readonly slot: number;
  readonly basis: number | null;
  /** The width of the text alone, whatever room its slot gives it. */
  readonly text: number;
  readonly marks: number;
}

async function readName(row: Locator): Promise<NameReading> {
  return row.evaluate((rowElement) => {
    const name = rowElement.querySelector<HTMLElement>(
      '[data-testid="task-list-row-name"]',
    );
    const marks = rowElement.querySelector<HTMLElement>(
      '[data-testid="task-row-marks"]',
    );
    if (name === null || marks === null) throw new Error("the row has no name");
    // The text node itself: the boxes around it are as wide as the slot.
    const walker = document.createTreeWalker(name, NodeFilter.SHOW_TEXT);
    const textNode = walker.nextNode();
    if (textNode === null) throw new Error("the name has no text");
    const range = document.createRange();
    range.selectNodeContents(textNode);
    const basis = Number.parseFloat(
      name.style.getPropertyValue("--task-name-floor"),
    );
    return {
      fit: marks.getAttribute("data-marks-fit"),
      slot: name.getBoundingClientRect().width,
      basis: Number.isNaN(basis) ? null : basis,
      text: range.getBoundingClientRect().width,
      marks: marks.getBoundingClientRect().width,
    };
  });
}

/**
 * The list width at which a short name and the full marks fit together but
 * the full floor and the full marks do not: measured with room to spare, so
 * the same rows give the same answer in any font.
 */
async function narrowFor(page: Page, short: Locator): Promise<number> {
  const wide = 400;
  await page.evaluate(`window.__sideTabStripProbe.setWidth(${String(wide)})`);
  await expect.poll(async () => (await readName(short)).fit).toBe("full");
  const spare = 10;
  const open = await readName(short);
  expect(open.text + spare, "a short name is under the floor").toBeLessThan(
    FLOOR - 20,
  );
  return wide - (open.slot - open.text - spare);
}

test.describe("a name's floor follows its own text", () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  test("a short name beside two labels keeps its own width, and the labels stay in full", async ({
    page,
  }) => {
    await openList(page, DESKTOP, "&names=1");
    const short = rowOf(page, "ab");
    const width = await narrowFor(page, short);
    await page.evaluate(
      `window.__sideTabStripProbe.setWidth(${String(width)})`,
    );
    await expect
      .poll(async () => (await readName(short)).slot)
      .toBeLessThan(FLOOR);
    const reading = await readName(short);
    expect(reading.fit, "its labels").toBe("full");
    expect(reading.basis, "its floor is the text").not.toBeNull();
    expect(reading.basis ?? 0, "its floor").toBeLessThanOrEqual(
      reading.text + 1,
    );
    expect(reading.basis ?? 0, "its floor").toBeGreaterThan(0);
    expect((await read(short)).chips, "the Failed chip").toBe(1);
  });

  test("a long name still takes the full floor and folds its labels in the same list", async ({
    page,
  }) => {
    await openList(page, DESKTOP, "&names=1");
    const width = await narrowFor(page, rowOf(page, "ab"));
    await page.evaluate(
      `window.__sideTabStripProbe.setWidth(${String(width)})`,
    );
    const long = rowOf(page, "untouched");
    await expect.poll(async () => (await readName(long)).fit).toBe("glyphs");
    const reading = await readName(long);
    expect(reading.basis, "its floor").toBe(FLOOR);
    expect(reading.slot, "its slot").toBeGreaterThanOrEqual(FLOOR - 1);
  });

  test("renaming a long name to a short one frees its labels without remounting them", async ({
    page,
  }) => {
    await openList(page, DESKTOP, "&names=1");
    const width = await narrowFor(page, rowOf(page, "ab"));
    await page.evaluate(
      `window.__sideTabStripProbe.setWidth(${String(width)})`,
    );
    const row = rowOf(page, "renamed");
    await expect.poll(async () => (await readName(row)).fit).toBe("glyphs");
    await row.getByTestId("task-row-marks").evaluate((marks) => {
      marks.setAttribute("data-probe-mounted", "1");
    });

    // The real gesture: Edit Title swaps the name for its input, Enter
    // commits it, and the name returns; the host then settles the new name.
    const centre = await centreOf(row.locator('[role="tab"]'));
    await page.mouse.click(centre.x, centre.y, { button: "right" });
    await page.getByRole("menuitem", { name: "Edit Title" }).click();
    const input = row.locator("input");
    await expect(input).toBeVisible();
    await input.fill("Cd");
    await input.press("Enter");
    await expect(input).toHaveCount(0);
    await page.evaluate(
      `window.__sideTabStripProbe.renameTask("fixture-renamed", "Cd")`,
    );

    await expect(rowOf(page, "renamed")).toContainText("Cd");
    await expect.poll(async () => (await readName(row)).fit).toBe("full");
    const reading = await readName(row);
    expect(reading.basis ?? 0, "its floor is the new text").toBeLessThanOrEqual(
      reading.text + 1,
    );
    await expect(
      row.locator('[data-testid="task-row-marks"][data-probe-mounted="1"]'),
    ).toHaveCount(1);
    expect((await read(row)).chips, "the Failed chip").toBe(1);
  });

  test("a long name left alone keeps its floor and its labels folded through a neighbour's rename", async ({
    page,
  }) => {
    await openList(page, DESKTOP, "&names=1");
    const width = await narrowFor(page, rowOf(page, "ab"));
    await page.evaluate(
      `window.__sideTabStripProbe.setWidth(${String(width)})`,
    );
    const long = rowOf(page, "untouched");
    await expect.poll(async () => (await readName(long)).fit).toBe("glyphs");
    const before = await readName(long);
    await page.evaluate(
      `window.__sideTabStripProbe.renameTask("fixture-renamed", "Cd")`,
    );
    await nextFrames(page, 6);
    const after = await readName(long);
    expect(after.fit).toBe(before.fit);
    expect(after.basis).toBe(FLOOR);
    expect(after.slot).toBeCloseTo(before.slot, 0);
  });
});
