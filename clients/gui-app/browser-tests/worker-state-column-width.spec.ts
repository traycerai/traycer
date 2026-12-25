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

const ROW = '[data-testid="courier-worker-row"]';

async function open(page: Page, root: number): Promise<void> {
  const query = new URLSearchParams({
    list: "working",
    theme: "dark",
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

test.describe("desktop 1280, state words", () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  test("only the worker name shows the open tooltip", async ({ page }) => {
    await open(page, 15);
    const row = page.locator(ROW).first();
    const state = row.locator("small");
    await state.hover();
    await row.getByRole("button").first().hover();
    await expect(page.getByRole("tooltip")).toContainText("Open this worker");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await state.hover();
    // Give the delayed tooltip trigger time to open before asserting absence.
    await page.waitForTimeout(700);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await expect(state).toHaveText("Working");
  });
});

test.describe("touch with classic scrollbars", () => {
  test.use({
    viewport: { width: 1280, height: 844 },
    hasTouch: true,
    isMobile: false,
    deviceScaleFactor: 1,
  });

  test("a list scrollbar keeps every row state in place as the viewport shrinks", async ({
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
      `list scrollHeight ${String(beforeScroll.scrollHeight)}, clientHeight ${String(beforeScroll.clientHeight)} before shrinking the viewport`,
    ).toBeLessThanOrEqual(beforeScroll.clientHeight);
    const before = await readStates(page);
    let duringScroll = beforeScroll;
    let overflowing = false;
    for (let height = 824; height >= 300; height -= 20) {
      await page.setViewportSize({ width: 1280, height });
      await nextFrames(page, 4);
      duringScroll = await listScroll(page);
      if (duringScroll.scrollHeight > duringScroll.clientHeight) {
        overflowing = true;
        break;
      }
    }
    expect(
      overflowing,
      `list scrollHeight ${String(duringScroll.scrollHeight)}, clientHeight ${String(duringScroll.clientHeight)} after shrinking the viewport`,
    ).toBe(true);
    const during = await readStates(page);
    expectStableStates(before, during);
  });
});

const screenshotPath = process.env["WORKER_STATE_SHOT_PATH"];
if (process.env["WORKER_STATE_SHOT"] === "1" && screenshotPath !== undefined) {
  test("owner picture: working list, dark, desktop", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page, 15);
    await expect(page.locator(ROW).first().locator("small")).toHaveText(
      "Working",
    );
    await page.screenshot({
      path: screenshotPath,
      animations: "disabled",
    });
  });
}
