import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The model list where it rests: as it opens, scrolled to either end, and after
// its popover's room changes. Only real layout says whether a row is cut.

test.use({ viewport: { width: 600, height: 600 } });

interface View {
  /** The rows any part of which is in view, in order. */
  readonly rows: readonly string[];
  readonly cut: readonly string[];
}

async function open(page: Page, selected: number): Promise<void> {
  await page.goto(`${fixture("model-rows-view")}?selected=${selected}`);
  await expect(page.getByRole("option").first()).toBeVisible();
  await nextFrames(page, 6);
}

function viewOf(page: Page): Promise<View> {
  return page.getByRole("listbox").evaluate((list) => {
    const frame = list.getBoundingClientRect();
    const shown = [...list.querySelectorAll('[role="option"]')]
      .map((row) => ({ row, box: row.getBoundingClientRect() }))
      .filter(
        ({ box }) => box.bottom > frame.top + 1 && box.top < frame.bottom - 1,
      );
    const name = (row: Element): string => row.id.replace(/^.*row_?-?/, "");
    return {
      rows: shown.map(({ row }) => name(row)),
      cut: shown
        .filter(
          ({ box }) => box.top < frame.top - 1 || box.bottom > frame.bottom + 1,
        )
        .map(({ row }) => name(row)),
    };
  });
}

async function wheel(page: Page, by: number): Promise<void> {
  await page.getByRole("listbox").hover();
  await page.mouse.wheel(0, by);
  await nextFrames(page, 10);
}

const setHeight = (page: Page, px: number): Promise<void> =>
  page.evaluate(`window.__modelRows.setHeight(${px})`);
const moveTo = (page: Page, index: number): Promise<void> =>
  page.evaluate(`window.__modelRows.moveTo(${index})`);

for (const selected of [0, 5, 10]) {
  test(`cuts no row as it opens on model ${selected}, nor at either end after the wheel`, async ({
    page,
  }) => {
    await open(page, selected);
    const opened = await viewOf(page);
    expect(opened.cut).toEqual([]);
    expect(opened.rows).toContain(`m${selected}`);

    await wheel(page, 2000);
    const end = await viewOf(page);
    expect(end.cut).toEqual([]);
    expect(end.rows.at(-1)).toBe("m10");

    await wheel(page, -2000);
    const start = await viewOf(page);
    expect(start.cut).toEqual([]);
    expect(start.rows.at(0)).toBe("m0");
  });
}

test("cuts no row once the keyboard is on the last model", async ({ page }) => {
  await open(page, 0);
  await moveTo(page, 10);
  await nextFrames(page, 10);

  const end = await viewOf(page);
  expect(end.cut).toEqual([]);
  expect(end.rows.at(-1)).toBe("m10");
});

test("stays the same list, on the same model, as its room changes", async ({
  page,
}) => {
  await open(page, 0);
  await moveTo(page, 8);
  await nextFrames(page, 10);
  const list = page.getByRole("listbox");
  await list.evaluate((element) => element.setAttribute("data-same", ""));

  for (const height of [140, 110, 260, 200]) {
    await setHeight(page, height);
    await nextFrames(page, 10);
    await expect(list).toHaveAttribute("data-same", "");
    const { rows, cut } = await viewOf(page);
    expect(rows, `at ${height}px`).toContain("m8");
    expect(cut, `at ${height}px`).not.toContain("m8");
  }
});

test("keeps the model it opened on in view as its room changes, once the keyboard went to the end and back", async ({
  page,
}) => {
  await open(page, 5);
  for (const index of [10, 9, 8, 7, 6, 5]) {
    await moveTo(page, index);
    await nextFrames(page, 4);
  }

  for (const height of [140, 260, 110]) {
    await setHeight(page, height);
    await nextFrames(page, 10);
    const { rows, cut } = await viewOf(page);
    expect(rows, `at ${height}px`).toContain("m5");
    expect(cut, `at ${height}px`).not.toContain("m5");
  }
});

test("opens on its model once a popover being placed has its room", async ({
  page,
}) => {
  await open(page, 7);
  await setHeight(page, 90);
  await nextFrames(page, 10);
  await setHeight(page, 240);
  await nextFrames(page, 10);

  const { rows, cut } = await viewOf(page);
  expect(cut).toEqual([]);
  expect(rows).toContain("m7");
});
