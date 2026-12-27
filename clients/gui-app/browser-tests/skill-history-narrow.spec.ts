import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";
import { underItsHeading } from "./support/table-headings.ts";

// History is a table with four columns under their heads. Under its 36rem
// breakpoint the heads hide and each row stacks, as the app's other tables in
// Settings do. It opens grouped by day, and a day's heading stays over its rows.
// The real `HistoryTab` is mounted by the `skill-history-narrow` fixture over
// changes and two pull requests, some by a bot with a very long name, a
// repository's update, a declined deletion whose words wrap, an accepted change
// and a deleted skill; `?width=` is the tab's width in px, and the fixture says
// what its other switches do.

const HEADS = ["Skill", "What happened", "Who", "When"] as const;
const NARROW_WIDTHS = [276, 360] as const;

async function openHistory(page: Page, query: string): Promise<Locator> {
  await page.goto(`${fixture("skill-history-narrow")}?${query}`);
  const table = page.getByRole("table", { name: "History" });
  // The row under the heads: a day.
  await expect(table.getByRole("row").nth(1)).toBeVisible();
  return table;
}

/** The row saying `happened`: its name, what happened, who and when. */
function partsOf(table: Locator, happened: string): Locator {
  return table.getByRole("row").filter({ hasText: happened }).getByRole("cell");
}

// Words that only one row says.
const ROWS = [
  "Edited · Who gets it: All of Acme",
  "Pull request #1234 merged",
  "Created",
  "Pull request #7 opened",
  "Updated from GitHub",
  "declined",
  "approved",
  "Deleted · can be restored",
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

for (const width of [1000, 553, 276]) {
  test(`runs nothing over in a ${String(width)}px table, where what happened wraps and a pull request's icon stays beside its words`, async ({
    page,
  }) => {
    const table = await openHistory(page, `width=${String(width)}`);
    const scroll = await table.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    expect(scroll.scrollWidth).toBeLessThanOrEqual(scroll.clientWidth);

    for (const happened of ["Pull request #1234 merged", "#7 opened"]) {
      const what = partsOf(table, happened).nth(1);
      const [cell, icon] = await Promise.all([
        boxOf(what),
        boxOf(what.getByRole("button", { name: /on GitHub$/ })),
      ]);
      expect(icon.x).toBeGreaterThanOrEqual(cell.x - 1);
      expect(icon.x + icon.width).toBeLessThanOrEqual(cell.x + cell.width + 1);
      expect(icon.y).toBeGreaterThanOrEqual(cell.y - 1);
      expect(icon.y + icon.height).toBeLessThanOrEqual(
        cell.y + cell.height + 1,
      );
    }
  });
}

test("says a skill's name whole on hover where it is cut, and nothing over one that is not", async ({
  page,
}) => {
  // A label opens after a wait, so the wait is run rather than slept through.
  await page.clock.install();
  const table = await openHistory(page, "width=553");
  const tooltip = page.getByRole("tooltip");

  await partsOf(table, "Updated from GitHub").nth(0).hover();
  await page.clock.runFor(2_000);
  await expect(tooltip).toHaveCount(0);

  await partsOf(table, "Edited · Who gets it").nth(0).hover();
  await page.clock.runFor(2_000);
  await expect(tooltip).toHaveText("release-notes-and-changelog-checklist");
});

for (const width of NARROW_WIDTHS) {
  test(`keeps "and 1 more" whole, on a line of its own, beside a long hit in a ${String(width)}px table`, async ({
    page,
  }) => {
    const table = await openHistory(page, `width=${String(width)}&several`);
    const hit = "quarterly-compliance-release-notes-and-changelog-checklist";
    await page.getByRole("searchbox", { name: "Search history" }).fill(hit);

    const others = table.getByText("and 1 more", { exact: true });
    // Whole: nothing cuts any of it off.
    await expect(others).toBeInViewport({ ratio: 1 });
    const [nameBox, othersBox, cellBox] = await Promise.all([
      boxOf(table.getByText(hit, { exact: true })),
      boxOf(others),
      boxOf(partsOf(table, "and 1 more").nth(0)),
    ]);
    expect(othersBox.y).toBeGreaterThanOrEqual(nameBox.y + nameBox.height - 1);
    expect(othersBox.x + othersBox.width).toBeLessThanOrEqual(
      cellBox.x + cellBox.width + 1,
    );
  });
}
