import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";
import { underItsHeading } from "./support/table-headings.ts";

// History is a table with four columns under their heads and Restore after them,
// and each row is one line. Under its 36rem breakpoint the heads hide and each
// row stacks, as the app's other tables in Settings do. It opens grouped by day,
// and a day's heading stays over its rows. The real `HistoryTab` is mounted by
// the `skill-activity-narrow` fixture over changes and two pull requests, one of
// each by a bot with a very long name, a repository's update, a declined
// deletion, an accepted change and a deleted skill; `?width=` is the tab's width
// in px, and the fixture says what its other switches do.

const HEADS = ["Skill", "What happened", "Who", "When"] as const;
const LONG_BOT_NAME =
  "Quarterly release notes and compliance documentation coordinator";
const NARROW_WIDTHS = [276, 360] as const;

async function openHistory(page: Page, query: string): Promise<Locator> {
  await page.goto(`${fixture("skill-activity-narrow")}?${query}`);
  const table = page.getByRole("table", { name: "History" });
  // The row under the heads: a day.
  await expect(table.getByRole("row").nth(1)).toBeVisible();
  return table;
}

/** The row saying `happened`: its name, what happened, who, when and Restore. */
function partsOf(table: Locator, happened: string): Locator {
  return table.getByRole("row").filter({ hasText: happened }).getByRole("cell");
}

const ROWS = [
  "Edited · Changed who gets it",
  "Pull request #1234 merged",
  "Created",
  "Pull request #7 raised",
  "Updated from tinyforge/agent-skills",
  "Deletion declined",
  "Change accepted",
  "Deleted",
] as const;

test("puts every row's parts under their heads in a wide table", async ({
  page,
}) => {
  const table = await openHistory(page, "width=900");

  for (const [column, head] of HEADS.entries()) {
    const headBox = await boxOf(table.getByText(head, { exact: true }));
    for (const happened of ROWS) {
      const partBox = await boxOf(partsOf(table, happened).nth(column));
      expect(Math.abs(partBox.x - headBox.x)).toBeLessThanOrEqual(1);
    }
  }
});

for (const width of NARROW_WIDTHS) {
  test(`hides the heads and stacks each row in a ${String(width)}px table, the name beside when, with nothing running over`, async ({
    page,
  }) => {
    const table = await openHistory(page, `width=${String(width)}`);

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
      const parts = partsOf(table, happened);
      const [name, what, who, when] = await Promise.all(
        [0, 1, 2, 3].map((index) => boxOf(parts.nth(index))),
      );
      // The name beside when, then what happened, then who.
      expect(when.x).toBeGreaterThanOrEqual(name.x + name.width - 1);
      expect(
        Math.abs(when.y + when.height / 2 - (name.y + name.height / 2)),
      ).toBeLessThanOrEqual(2);
      expect(what.y).toBeGreaterThanOrEqual(name.y + name.height - 1);
      expect(who.y).toBeGreaterThanOrEqual(what.y + what.height - 1);
      for (const part of [name, what, who, when]) {
        expect(part.x).toBeGreaterThanOrEqual(tableBox.x - 1);
        expect(part.x + part.width).toBeLessThanOrEqual(
          tableBox.x + tableBox.width + 1,
        );
      }
    }
  });
}

test("puts a deleted skill's Restore under when in a narrow table, beside what happened", async ({
  page,
}) => {
  const table = await openHistory(page, "width=360");
  const parts = partsOf(table, "Deleted");
  const [what, who, when, restore] = await Promise.all([
    boxOf(parts.nth(1)),
    boxOf(parts.nth(2)),
    boxOf(parts.nth(3)),
    boxOf(parts.getByRole("button", { name: "Restore" })),
  ]);

  expect(restore.y).toBeGreaterThanOrEqual(when.y + when.height - 1);
  for (const part of [what, who])
    expect(restore.x).toBeGreaterThanOrEqual(part.x + part.width - 1);
  const tableBox = await boxOf(table);
  expect(restore.x + restore.width).toBeLessThanOrEqual(
    tableBox.x + tableBox.width,
  );
});

// With the heads hidden, the line over what comes first would double the box's
// own edge, so it lies under that.
for (const first of ["a heading", "a row"]) {
  test(`draws no second edge under the box's own where ${first} comes first in a narrow table`, async ({
    page,
  }) => {
    const table = await openHistory(page, "width=360");
    if (first === "a row") {
      await page.getByRole("button", { name: /^Group by/ }).click();
      await page.getByRole("menuitemradio", { name: "None" }).click();
    }
    const underHeads = table
      .getByRole("row")
      .filter({ has: page.getByRole("cell") });

    await expect(underHeads.first()).toContainText(
      first === "a row" ? "release-notes" : "Today",
    );
    const [tableBox, firstBox] = await Promise.all([
      boxOf(table),
      boxOf(underHeads.first()),
    ]);
    expect(Math.abs(firstBox.y - tableBox.y)).toBeLessThanOrEqual(0.5);
  });
}

test("keeps each day's heading over its own rows as they scroll", async ({
  page,
}) => {
  const table = await openHistory(page, "width=900&height=400&extra=30");
  const pane = page.locator("[data-settings-panel-pane]");
  const today = table.getByRole("button", { name: /^Today/ });
  const yesterday = table.getByRole("button", { name: /^Yesterday/ });
  const fromPaneTop = async (heading: Locator) =>
    (await boxOf(heading)).y - (await boxOf(pane)).y;

  // Into the middle of today's rows, then of yesterday's.
  await pane.evaluate((element) => {
    element.scrollTop = 600;
  });
  await expect.poll(() => fromPaneTop(today)).toBeCloseTo(0, -1);

  await pane.evaluate((element) => {
    element.scrollTop = 2000;
  });
  await expect.poll(() => fromPaneTop(yesterday)).toBeCloseTo(0, -1);
  await expect(today).not.toBeInViewport();
});

test("never leaves the row Shift+Tab goes up to under a heading", async ({
  page,
}) => {
  const table = await openHistory(page, "width=400&height=400&extra=30");
  const pane = page.locator("[data-settings-panel-pane]");
  await pane.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const oldest = table.getByRole("button", { name: /^earlier-skill-29/ });
  await oldest.focus();

  // Past yesterday's rows and its heading, and on into today's.
  const focused = page.locator(":focus");
  for (let press = 1; press <= 45; press += 1) {
    await page.keyboard.press("Shift+Tab");
    await nextFrames(page, 2);
    if ((await focused.getAttribute("aria-expanded")) !== null) continue;
    expect(
      await underItsHeading(page),
      `press ${String(press)}`,
    ).toBeLessThanOrEqual(1);
  }
  await expect(focused).toContainText("new-skill-");
});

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
  const table = await openHistory(page, "width=553");
  await expect(table.getByText("Skill", { exact: true })).toBeVisible();

  for (const happened of ROWS) {
    const parts = partsOf(table, happened);
    for (const column of HEADS.keys()) {
      const { height, lineHeight } = await parts
        .nth(column)
        .evaluate((element) => ({
          height: element.getBoundingClientRect().height,
          lineHeight: parseFloat(getComputedStyle(element).lineHeight),
        }));
      expect(height).toBeLessThan(lineHeight * 1.5);
    }
  }

  const heights: number[] = [];
  for (const happened of ROWS) {
    const row = table.getByRole("row").filter({ hasText: happened });
    heights.push((await boxOf(row)).height);
  }
  // Restore is a button, which stands a little higher than a line of words.
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1);

  // Who did it has one line's room, which hides what wraps out of it. A short
  // name that does not fit beside "Proposed by" stands alone on the row that
  // raised the pull request.
  const raiser = partsOf(table, "Pull request #7 raised").nth(2);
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
  const stayed = partsOf(table, "Pull request #1234 merged")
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
  const what = partsOf(table, "Pull request #1234 merged").nth(1);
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
  // The arrow goes on beside its words, not with the ones given up.
  const arrow = what.getByRole("img", { name: "Opens on GitHub" });
  expect(await isShownIn(arrow, numberLine)).toBe(true);
  const [numberBox, arrowBox] = await Promise.all([
    boxOf(number),
    boxOf(arrow),
  ]);
  expect(arrowBox.x).toBeGreaterThanOrEqual(numberBox.x + numberBox.width - 1);
  expect(arrowBox.x - (numberBox.x + numberBox.width)).toBeLessThanOrEqual(8);
  const short = partsOf(table, "Pull request #7 raised")
    .nth(2)
    .getByText("Scribe", { exact: true });
  expect(
    await short.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
});

test('shows "Proposed by" beside a name it fits with', async ({ page }) => {
  const table = await openHistory(page, "width=900");

  const who = partsOf(table, "Pull request #7 raised").nth(2);
  const name = who.getByText("Scribe", { exact: true });
  const line = name.locator("..");
  await expect(name).toBeVisible();
  expect(await isShownIn(name, line)).toBe(true);
  expect(
    await isShownIn(who.getByText("Proposed by", { exact: true }), line),
  ).toBe(true);
  const what = partsOf(table, "Pull request #1234 merged").nth(1);
  const number = what.getByText("#1234 merged", { exact: true });
  await expect(number).toBeVisible();
  expect(
    await isShownIn(
      what.getByText("Pull request", { exact: true }),
      number.locator("../.."),
    ),
  ).toBe(true);
});

test("says whose change was accepted where there is room, and keeps the decision whole where there is not", async ({
  page,
}) => {
  const wide = await openHistory(page, "width=1000");
  const asker = partsOf(wide, "Change accepted")
    .nth(1)
    .getByText("from Mo Member", { exact: true });
  await expect(asker).toBeVisible();
  expect(await isShownIn(asker, asker.locator(".."))).toBe(true);
  expect(
    await asker.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);

  const narrow = await openHistory(page, "width=553");
  const decided = partsOf(narrow, "Change accepted")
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
  const table = await openHistory(page, "width=600");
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

test("says a skill's name whole on hover where it is cut, and nothing over one that is not", async ({
  page,
}) => {
  // A label opens after a wait, so the wait is run rather than slept through.
  await page.clock.install();
  const table = await openHistory(page, "width=553");
  const tooltip = page.getByRole("tooltip");

  await partsOf(table, "Updated from tinyforge/agent-skills").nth(0).hover();
  await page.clock.runFor(2_000);
  await expect(tooltip).toHaveCount(0);

  await partsOf(table, "Edited · Changed who gets it").nth(0).hover();
  await page.clock.runFor(2_000);
  await expect(tooltip).toHaveText("release-notes-and-changelog-checklist");
});
