import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A Tasks-list row holds up to three marks together, left to right: the agent
// meter, the Needs you label, the Failed label, and its time only when none
// shows. In real Chrome: nothing is clipped at the desktop's 1280, on the
// phone's 390 (the list in its drawer, each row's marks inside the card
// opener) and in a list only 192 wide, where the labels fold to their glyphs,
// the meter is never cut and the name keeps a readable floor.
//
// The fixture is the real strip's task list with one task for each
// combination (`?tasks=marks`). Pictures: dark, at 1280 and 390, are attached;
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

/** Where a form draws the list: the strip's task list, or the phone's drawer. */
interface Form {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  /** The strip's width; the phone's drawer sizes itself. */
  readonly list: number | null;
}

async function openList(page: Page, form: Form, query: string): Promise<void> {
  if (form.list === null) {
    await page.goto(`${fixture("mobile-task-list-drawer")}?marks=1${query}`);
    await page.waitForFunction(
      "window.__mobileTaskListDrawerProbe?.ready === true",
    );
  } else {
    await page.goto(
      `${fixture("side-tab-strip")}?edge=left&tasks=marks${query}`,
    );
    await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
    await page.evaluate(
      `window.__sideTabStripProbe.setWidth(${String(form.list)})`,
    );
  }
  await expect(page.getByTestId("tab-epic-fixture-quiet")).toBeVisible();
  await page.mouse.move(1, form.height - 10);
  await nextFrames(page, 6);
}

function rowOf(page: Page, id: RowId): Locator {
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
  return row.evaluate((rowElement) => {
    const marks = rowElement.querySelector('[data-testid="task-row-marks"]');
    const drawn = (root: Element, selector: string): HTMLElement[] =>
      Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
        (part) => part.closest("[inert]") === null,
      );
    const rowBox = rowElement.getBoundingClientRect();
    const name = rowElement.querySelector<HTMLElement>(
      '[data-testid="task-list-row-name"]',
    );
    const nameText = name?.querySelector<HTMLElement>(".header-tab-title-text");
    const base = {
      nameWidth: name?.getBoundingClientRect().width ?? 0,
      nameNatural: nameText?.scrollWidth ?? 0,
      nameRight: name?.getBoundingClientRect().right ?? 0,
      marksLeft:
        marks instanceof HTMLElement
          ? marks.getBoundingClientRect().left
          : null,
      hasTime: /\b\d+[smhd]\b|\bnow\b/.test(rowElement.textContent),
    };
    if (!(marks instanceof HTMLElement)) {
      return {
        ...base,
        parts: [],
        partsRight: null,
        markRight: null,
        partsLeft: null,
        markLeft: null,
        fullMarks: fullMarks,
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
    const meter = drawn(marks, '[data-testid="side-tab-meter"]').at(0);
    const measureLine = marks.querySelector("[inert]")?.firstElementChild;
    const fullMarks =
      (meter === undefined ? 0 : meter.offsetWidth + 6) +
      (measureLine instanceof HTMLElement ? measureLine.offsetWidth : 0);
    const tags: Array<[string, string]> = [
      ["meter", '[data-testid="side-tab-meter"]'],
      ["needs-you", '[data-testid="task-row-needs-you-label"]'],
      ["failed", '[data-testid="side-tab-failed-chip"]'],
      ["failed", '[data-testid="task-row-failed-glyph"]'],
    ];
    const found: Array<{ readonly name: string; readonly left: number }> = [];
    const clipped: string[] = [];
    let partsRight = Number.NEGATIVE_INFINITY;
    for (const [label, selector] of tags) {
      for (const part of drawn(marks, selector)) {
        const box = part.getBoundingClientRect();
        found.push({ name: label, left: box.left });
        partsRight = Math.max(partsRight, box.right);
        if (
          box.left < markBox.left - 0.5 ||
          box.right > markBox.right + 0.5 ||
          box.left < rowBox.left - 0.5 ||
          box.right > rowBox.right + 0.5
        ) {
          clipped.push(label);
        }
      }
    }
    found.sort((a, b) => a.left - b.left);
    const needs = drawn(marks, '[data-testid="task-row-needs-you-label"]').at(
      0,
    );
    const failedGlyph = drawn(
      marks,
      '[data-testid="task-row-failed-glyph"]',
    ).at(0);
    const folded = marks.getAttribute("data-marks-fit") === "glyphs";
    const wordsKept =
      !folded ||
      ((needs === undefined ||
        (needs.textContent.includes("Needs you") &&
          Array.from(needs.querySelectorAll("span")).every(
            (part) =>
              part.textContent !== "Needs you" ||
              part.classList.contains("sr-only"),
          ))) &&
        (failedGlyph === undefined ||
          failedGlyph.textContent.includes("Failed")));
    return {
      ...base,
      parts: found.map((part) => part.name),
      partsRight: found.length === 0 ? null : partsRight,
      markRight: markBox.right,
      partsLeft: found.length === 0 ? null : (found[0]?.left ?? null),
      markLeft: markBox.left,
      fullMarks:
        (drawn(marks, '[data-testid="side-tab-meter"]')[0] === undefined
          ? 0
          : (drawn(marks, '[data-testid="side-tab-meter"]')[0]?.offsetWidth ??
              0) + 6) +
        ((
          marks.querySelector("[inert]")
            ?.firstElementChild as HTMLElement | null
        )?.offsetWidth ?? 0),
      gapAllowance:
        Number.parseFloat(
          getComputedStyle(
            rowElement.querySelector('[role="tab"]') ?? rowElement,
          ).columnGap,
        ) +
        Number.parseFloat(
          getComputedStyle(
            rowElement.querySelector(
              '[data-testid="task-list-row-card-opener"]',
            ) ?? rowElement,
          ).paddingLeft,
        ),
      pips: drawn(marks, "[data-pip]").map(
        (pip) => pip.getAttribute("data-pip") ?? "",
      ),
      more:
        drawn(marks, '[data-testid="side-tab-meter-more"]').at(0)
          ?.textContent ?? null,
      fit: marks.getAttribute("data-marks-fit"),
      clipped,
      markBoxCut: marks.scrollWidth > marks.clientWidth + 1,
      foldedWordsKept: wordsKept,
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
const PHONE: Form = { name: "390", width: 390, height: 800, list: null };
const FORMS: ReadonlyArray<Form> = [
  DESKTOP,
  PHONE,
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

for (const form of [PHONE, DESKTOP, { ...DESKTOP, name: "192", list: 192 }]) {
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

test.describe("in the phone's drawer", () => {
  test.use({ viewport: { width: 390, height: 800 }, deviceScaleFactor: 1 });

  test("the marks sit inside the card opener, which they describe", async ({
    page,
  }) => {
    await openList(page, PHONE, "");

    const opener = rowOf(page, "everything").getByTestId(
      "task-list-row-card-opener",
    );
    await expect(opener).toHaveAttribute("aria-label", "Show its card");
    const marks = opener.getByTestId("task-row-marks");
    await expect(marks).toHaveCount(1);
    const id = await marks.getAttribute("id");
    expect(id).not.toBeNull();
    await expect(opener).toHaveAttribute("aria-describedby", id ?? "");
    const box = await opener.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(34);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(34);
  });
});

for (const form of [DESKTOP, PHONE, DEFAULT]) {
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
