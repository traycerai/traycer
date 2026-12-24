import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";

// Activity is a table with four columns under their heads. Under its 36rem
// breakpoint the heads hide and each row stacks, as the app's other tables in
// Settings do. The real `ActivityTab` is mounted by the `skill-activity-narrow`
// fixture over two changes and two pull requests, one of each by a bot with a
// very long name, a repository's update, a declined removal and an accepted
// change; `?width=` is the tab's width in px.

const HEADS = ["Skill", "What happened", "Who", "When"] as const;
const LONG_BOT_NAME =
  "Quarterly release notes and compliance documentation coordinator";
const NARROW_WIDTHS = [276, 360] as const;

async function openActivity(page: Page, width: number): Promise<Locator> {
  await page.goto(`${fixture("skill-activity-narrow")}?width=${String(width)}`);
  const table = page.getByRole("table", { name: "Activity" });
  // The head row and the seven things that happened.
  await expect(table.getByRole("row")).not.toHaveCount(0);
  await expect(table.getByText("Pull request #1234 merged")).toBeVisible();
  return table;
}

/** The cells of the row saying `happened`: name, what, who, when, View. */
function cellsOf(table: Locator, happened: string): Locator {
  return table.getByRole("row").filter({ hasText: happened }).getByRole("cell");
}

const ROWS = [
  "Edited · Applies to changed",
  "Pull request #1234 merged",
  "Created",
  "Pull request #7 raised",
  "Updated from tinyforge/agent-skills",
  "Removal declined",
  "Change accepted",
] as const;

test("puts every row's cells under their heads in a wide table", async ({
  page,
}) => {
  const table = await openActivity(page, 900);

  for (const [column, head] of HEADS.entries()) {
    const headBox = await boxOf(table.getByText(head, { exact: true }));
    for (const happened of ROWS) {
      const cellBox = await boxOf(cellsOf(table, happened).nth(column));
      expect(Math.abs(cellBox.x - headBox.x)).toBeLessThanOrEqual(1);
    }
  }
});

for (const width of NARROW_WIDTHS) {
  test(`hides the heads and stacks each row in a ${String(width)}px table, with nothing running over`, async ({
    page,
  }) => {
    const table = await openActivity(page, width);

    // The heads take no room on the screen, and a screen reader still has them.
    for (const head of HEADS) {
      const column = table.getByRole("columnheader", {
        name: head,
        exact: true,
      });
      await expect(column).toHaveCount(1);
      const heads = await boxOf(column.locator("../.."));
      expect(heads.width).toBeLessThanOrEqual(1);
      expect(heads.height).toBeLessThanOrEqual(1);
    }
    const scroll = await table.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    expect(scroll.scrollWidth).toBeLessThanOrEqual(scroll.clientWidth);
    const tableBox = await boxOf(table);
    for (const happened of ROWS) {
      const cells = cellsOf(table, happened);
      const [name, what, who, when, view] = await Promise.all(
        [0, 1, 2, 3, 4].map((index) => boxOf(cells.nth(index))),
      );
      // Name and View, then what happened, then who and when.
      expect(what.y).toBeGreaterThanOrEqual(name.y + name.height - 1);
      expect(who.y).toBeGreaterThanOrEqual(what.y + what.height - 1);
      expect(when.y).toBeGreaterThanOrEqual(what.y + what.height - 1);
      for (const cell of [name, what, who, when, view]) {
        expect(cell.x).toBeGreaterThanOrEqual(tableBox.x - 1);
        expect(cell.x + cell.width).toBeLessThanOrEqual(
          tableBox.x + tableBox.width + 1,
        );
      }
    }
    for (const button of await table.getByRole("button").all()) {
      await expect(button).toBeVisible();
    }
    // With the heads hidden, the first row would double the box's own edge.
    const rows = table.getByRole("row").filter({ has: page.getByRole("cell") });
    await expect(rows.first()).toHaveCSS("border-top-width", "0px");
    await expect(rows.nth(1)).toHaveCSS("border-top-width", "1px");
  });
}

/** Whether `part` is inside what `clip` shows, rather than above or below it. */
async function isShownIn(part: Locator, clip: Locator): Promise<boolean> {
  const partBox = await boxOf(part);
  const clipBox = await boxOf(clip);
  return (
    partBox.y >= clipBox.y - 1 &&
    partBox.y + partBox.height <= clipBox.y + clipBox.height + 1
  );
}

test('keeps every row on one line and one height in a 553px table, where "Proposed by" gives way on a raised pull request and stays on a merged one', async ({
  page,
}) => {
  const table = await openActivity(page, 553);
  await expect(table.getByText("Skill", { exact: true })).toBeVisible();

  for (const happened of ROWS) {
    const cells = cellsOf(table, happened);
    for (const column of HEADS.keys()) {
      const { height, lineHeight } = await cells
        .nth(column)
        .evaluate((element) => ({
          height: element.getBoundingClientRect().height,
          lineHeight: parseFloat(getComputedStyle(element).lineHeight),
        }));
      expect(height).toBeLessThan(lineHeight * 1.5);
    }
  }

  // The declined removal has no View to make it as high as the others.
  const heights: number[] = [];
  for (const happened of ROWS) {
    const row = table.getByRole("row").filter({ hasText: happened });
    heights.push((await boxOf(row)).height);
  }
  expect(heights).toEqual(ROWS.map(() => heights[0]));

  // Who did it has one line's room, which hides what wraps out of it. A short
  // name that does not fit beside "Proposed by" stands alone on the row that
  // raised the pull request.
  const raiser = cellsOf(table, "Pull request #7 raised").nth(2);
  const alone = raiser.getByText("Scribe", { exact: true });
  const line = alone.locator("..");
  await expect(alone).toBeVisible();
  expect(await isShownIn(alone, line)).toBe(true);
  expect(
    await isShownIn(raiser.getByText("Proposed by", { exact: true }), line),
  ).toBe(false);
  // Merged, the words stay, since the name alone would say who merged it: the
  // name is cut instead, and whole on hover.
  const merged = `Proposed by ${LONG_BOT_NAME}`;
  const stayed = cellsOf(table, "Pull request #1234 merged")
    .nth(2)
    .getByText(merged, { exact: true });
  await expect(stayed).toBeVisible();
  expect(
    await stayed.evaluate(
      (element) => element.scrollWidth > element.clientWidth,
    ),
  ).toBe(true);
  await stayed.hover();
  await expect(page.getByRole("tooltip")).toHaveText(merged);
  // "What happened" gives up "Pull request" the same way.
  const what = cellsOf(table, "Pull request #1234 merged").nth(1);
  const number = what.getByText("#1234 merged", { exact: true });
  const numberLine = number.locator("..");
  await expect(number).toBeVisible();
  expect(await isShownIn(number, numberLine)).toBe(true);
  expect(
    await isShownIn(
      what.getByText("Pull request", { exact: true }),
      numberLine,
    ),
  ).toBe(false);
  const short = cellsOf(table, "Pull request #7 raised")
    .nth(2)
    .getByText("Scribe", { exact: true });
  expect(
    await short.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
});

test('shows "Proposed by" beside a name it fits with', async ({ page }) => {
  const table = await openActivity(page, 900);

  const who = cellsOf(table, "Pull request #7 raised").nth(2);
  const name = who.getByText("Scribe", { exact: true });
  const line = name.locator("..");
  await expect(name).toBeVisible();
  expect(await isShownIn(name, line)).toBe(true);
  expect(
    await isShownIn(who.getByText("Proposed by", { exact: true }), line),
  ).toBe(true);
  const what = cellsOf(table, "Pull request #1234 merged").nth(1);
  const number = what.getByText("#1234 merged", { exact: true });
  await expect(number).toBeVisible();
  expect(
    await isShownIn(
      what.getByText("Pull request", { exact: true }),
      number.locator(".."),
    ),
  ).toBe(true);
});

test("says whose change was accepted where there is room, and keeps the decision whole where there is not", async ({
  page,
}) => {
  const wide = await openActivity(page, 900);
  const asker = cellsOf(wide, "Change accepted")
    .nth(1)
    .getByText("from Mo Member", { exact: true });
  await expect(asker).toBeVisible();
  expect(await isShownIn(asker, asker.locator(".."))).toBe(true);
  expect(
    await asker.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);

  const narrow = await openActivity(page, 553);
  const decided = cellsOf(narrow, "Change accepted")
    .nth(1)
    .getByText("Change accepted", { exact: true });
  await expect(decided).toBeVisible();
  const line = decided.locator("..");
  expect(await isShownIn(decided, line)).toBe(true);
  const [wordsBox, lineBox] = await Promise.all([boxOf(decided), boxOf(line)]);
  expect(wordsBox.x + wordsBox.width).toBeLessThanOrEqual(
    lineBox.x + lineBox.width + 1,
  );
});

test("shows what happened whole on hover where it is cut", async ({ page }) => {
  const table = await openActivity(page, 600);
  const words = table.getByText("Updated from tinyforge/agent-skills", {
    exact: true,
  });
  await expect(words).toBeVisible();
  expect(
    await words.evaluate(
      (element) => element.scrollWidth > element.clientWidth,
    ),
  ).toBe(true);

  await words.hover();

  await expect(page.getByRole("tooltip")).toHaveText(
    "Updated from tinyforge/agent-skills",
  );
});
