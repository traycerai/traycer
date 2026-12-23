import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";

// Activity is a table with four columns under their heads. Under its 36rem
// breakpoint the heads hide and each row stacks, as the app's other tables in
// Settings do. The real `ActivityTab` is mounted by the `skill-activity-narrow`
// fixture over two changes and a merged pull request, one of the changes and
// the pull request by a bot with a very long name; `?width=` is the tab's width
// in px.

const HEADS = ["Skill", "What happened", "Who", "When"] as const;
const NARROW_WIDTHS = [276, 360] as const;

async function openActivity(page: Page, width: number): Promise<Locator> {
  await page.goto(
    `${fixture("skill-activity-narrow")}?width=${String(width)}`,
  );
  const table = page.getByRole("table", { name: "Activity" });
  // The head row and the three things that happened.
  await expect(table.getByRole("row")).not.toHaveCount(0);
  await expect(table.getByText("Pull request #1234 merged")).toBeVisible();
  return table;
}

/** The cells of the row saying `happened`: name, what, who, when, View. */
function cellsOf(table: Locator, happened: string): Locator {
  return table
    .getByRole("row")
    .filter({ hasText: happened })
    .getByRole("cell");
}

const ROWS = [
  "Edited · Applies to changed",
  "Pull request #1234 merged",
  "Created",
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

    for (const head of HEADS) {
      await expect(table.getByText(head, { exact: true })).toBeHidden();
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
  });
}
