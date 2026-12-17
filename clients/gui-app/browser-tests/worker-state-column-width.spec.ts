import { expect, test, type Page } from "@playwright/test";

import {
  chromeLaunchOptions,
  fixture,
  nextFrames,
} from "./support/fixtures.ts";

test.use({
  launchOptions: {
    ...chromeLaunchOptions([]),
    ignoreDefaultArgs: ["--hide-scrollbars"],
  },
});

declare global {
  interface Window {
    __setWorkerDoing(workerId: string, line: string | null): void;
  }
}

// The state column of the Workers list keeps one width while the list is
// open: one row's state turning into a long line (an older host's raw
// command, a long file name) moves no row's state, and is cut inside the
// column. Read from layout boxes against the worker-list-alignment fixture,
// its six short working workers (`stops=all`).

const ROW = '[data-testid="courier-worker-row"]';
const LONG_COMMAND = `zsh -lc "tail -n 16 'output.log' && grep -R something-quite-long ./a/b/c"`;
const LONG_FILE = "Editing some-very-long-file-name-for-the-worker-list.tsx";

async function open(page: Page, root: number): Promise<void> {
  const query = new URLSearchParams({
    list: "working",
    root: String(root),
    stops: "all",
  });
  await page.goto(`${fixture("worker-list-alignment")}?${query.toString()}`);
  await expect(page.locator(ROW)).toHaveCount(6);
  await nextFrames(page, 4);
}

interface StateReading {
  /** The row's own child that holds the state's words. */
  readonly cellX: number;
  readonly cellWidth: number;
  /** Where the words' first character starts. */
  readonly textX: number;
}

function readStates(page: Page): Promise<ReadonlyArray<StateReading>> {
  return page.locator(ROW).evaluateAll((rows) =>
    rows.map((row) => {
      const small = row.querySelector("small");
      if (small === null) throw new Error("a row has no state words");
      let cell: Element | null = small;
      while (cell !== null && cell.parentElement !== row) {
        cell = cell.parentElement;
      }
      if (cell === null) throw new Error("the state is outside its row");
      const range = document.createRange();
      range.selectNodeContents(small);
      const first = range.getClientRects().item(0);
      if (first === null) throw new Error("the state words have no box");
      const box = cell.getBoundingClientRect();
      return { cellX: box.x, cellWidth: box.width, textX: first.x };
    }),
  );
}

/** Whether the first row's state words are cut, and on how many lines. */
function readFirstLabel(
  page: Page,
): Promise<{ readonly cut: boolean; readonly lines: number }> {
  return page
    .locator(ROW)
    .first()
    .locator("small")
    .evaluate((small) => {
      const range = document.createRange();
      range.selectNodeContents(small);
      const clip = small.getBoundingClientRect();
      const tops = Array.from(range.getClientRects())
        .filter((rect) => rect.bottom > clip.top && rect.top < clip.bottom)
        .map((rect) => Math.round(rect.y));
      return {
        cut: small.scrollWidth > small.clientWidth,
        lines: new Set(tops).size,
      };
    });
}

/** Sets the first worker's host line and waits for the row to show `shown`. */
async function setFirstDoing(
  page: Page,
  line: string | null,
  shown: string,
): Promise<void> {
  await page.evaluate((next) => {
    window.__setWorkerDoing("wla-s0", next);
  }, line);
  await expect(page.locator(ROW).first().locator("small")).toHaveText(shown);
  await nextFrames(page, 4);
}

function spread(values: ReadonlyArray<number>): number {
  return Math.max(...values) - Math.min(...values);
}

function listScroll(page: Page): Promise<{
  readonly scrollHeight: number;
  readonly clientHeight: number;
}> {
  return page.locator('[data-worker-list="working"]').evaluate((list) => ({
    scrollHeight: list.scrollHeight,
    clientHeight: list.clientHeight,
  }));
}

function expectStableStates(
  before: ReadonlyArray<StateReading>,
  during: ReadonlyArray<StateReading>,
): void {
  for (const key of ["cellX", "textX", "cellWidth"] as const) {
    const values = [...before, ...during].map((reading) => reading[key]);
    expect(
      spread(values),
      `${key} before and during: ${values.join(", ")}`,
    ).toBeLessThanOrEqual(0.5);
  }
}

for (const touch of [false, true] as const) {
  test.describe(touch ? "phone 390, touch" : "desktop 1280", () => {
    test.use({
      viewport: touch
        ? { width: 390, height: 844 }
        : { width: 1280, height: 800 },
      deviceScaleFactor: 1,
      isMobile: touch,
      hasTouch: touch,
    });

    test("every row's state starts at one x before, during and after one row's line changes", async ({
      page,
    }) => {
      await open(page, 15);
      const before = await readStates(page);
      await setFirstDoing(page, LONG_COMMAND, LONG_COMMAND);
      const during = await readStates(page);
      await setFirstDoing(page, null, "Working");
      const after = await readStates(page);
      const all = [...before, ...during, ...after];
      for (const key of ["cellX", "textX", "cellWidth"] as const) {
        const values = all.map((reading) => reading[key]);
        expect(
          spread(values),
          `${key} of every row, before, during and after: ${values.join(", ")}`,
        ).toBeLessThanOrEqual(0.5);
      }
    });
  });
}

test.describe("desktop 1280, state words", () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  test("a long file label is cut on one line and its tooltip holds it whole", async ({
    page,
  }) => {
    await open(page, 15);
    await setFirstDoing(page, LONG_FILE, LONG_FILE);
    expect(await readFirstLabel(page)).toEqual({ cut: true, lines: 1 });
    await page.locator(ROW).first().locator("small").hover();
    await expect(page.getByRole("tooltip")).toHaveText(LONG_FILE);
  });

  for (const root of [15, 20] as const) {
    test(`"Running a command" is whole on one line at root ${String(root)}`, async ({
      page,
    }) => {
      await open(page, root);
      await setFirstDoing(page, "Running a command", "Running a command");
      expect(await readFirstLabel(page)).toEqual({ cut: false, lines: 1 });
    });
  }
});

test.describe("touch with classic scrollbars", () => {
  test.use({
    viewport: { width: 1280, height: 844 },
    hasTouch: true,
    isMobile: false,
    deviceScaleFactor: 1,
  });

  test("a wrapped state keeps every row in place when the list gains a scrollbar", async ({
    page,
  }) => {
    await open(page, 15);
    const pointer = await page.evaluate(
      () => matchMedia("(pointer: coarse)").matches,
    );
    expect(pointer, "the browser exposes a coarse primary pointer").toBe(true);

    const beforeScroll = await listScroll(page);
    expect(
      beforeScroll.scrollHeight,
      `list scrollHeight ${String(beforeScroll.scrollHeight)}, clientHeight ${String(beforeScroll.clientHeight)} before the line changes`,
    ).toBeLessThanOrEqual(beforeScroll.clientHeight);
    const before = await readStates(page);
    await setFirstDoing(page, LONG_COMMAND, LONG_COMMAND);
    const duringScroll = await listScroll(page);
    expect(
      duringScroll.scrollHeight,
      `list scrollHeight ${String(duringScroll.scrollHeight)}, clientHeight ${String(duringScroll.clientHeight)} during the line change`,
    ).toBeGreaterThan(duringScroll.clientHeight);
    expect(await readFirstLabel(page)).toMatchObject({ lines: 2 });
    const during = await readStates(page);
    expectStableStates(before, during);
  });
});

test.describe("fine pointer with classic scrollbars", () => {
  test.use({
    viewport: { width: 1280, height: 844 },
    deviceScaleFactor: 1,
  });

  test("a long state stays on one line without changing the list scroll range", async ({
    page,
  }) => {
    await open(page, 15);
    expect(
      await page.evaluate(() => matchMedia("(pointer: fine)").matches),
      "the browser exposes a fine primary pointer",
    ).toBe(true);
    const beforeScroll = await listScroll(page);
    const before = await readStates(page);
    await setFirstDoing(page, LONG_COMMAND, LONG_COMMAND);
    const duringScroll = await listScroll(page);
    expect(
      duringScroll.scrollHeight,
      `list scrollHeight ${String(duringScroll.scrollHeight)} during the line change, was ${String(beforeScroll.scrollHeight)}`,
    ).toBe(beforeScroll.scrollHeight);
    expect(await readFirstLabel(page)).toMatchObject({ lines: 1 });
    const during = await readStates(page);
    expectStableStates(before, during);
  });
});
