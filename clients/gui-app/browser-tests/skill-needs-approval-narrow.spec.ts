import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";

// The real Needs approval panel over three waiting skills, mounted by the
// `skill-needs-approval-narrow` fixture; `?width=` is the panel's width in px.
// Under its container breakpoint a long-named bot is cut at its end, and what
// is asked, the age and the buttons stay whole.

const LONG_BOT_NAME =
  "Quarterly release notes and compliance documentation coordinator";

interface Measure {
  readonly clientWidth: number;
  readonly scrollWidth: number;
  readonly textOverflow: string;
}

function measureOf(locator: Locator): Promise<Measure> {
  return locator.evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
    textOverflow: getComputedStyle(element).textOverflow,
  }));
}

async function expectWhole(locator: Locator): Promise<void> {
  await expect(locator).toBeVisible();
  const { clientWidth, scrollWidth } = await measureOf(locator);
  expect(clientWidth).toBeGreaterThan(0);
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
}

/** The panel's table, whose content runs over no edge of it. */
async function openTable(page: Page, width: number): Promise<Locator> {
  await page.goto(
    `${fixture("skill-needs-approval-narrow")}?width=${String(width)}`,
  );
  const table = page.getByRole("table", { name: "Needs approval" });
  await expectWhole(table);
  return table;
}

function rowOf(table: Locator, skill: string): Locator {
  return table.getByRole("row").filter({
    has: table.page().getByRole("button", { name: skill, exact: true }),
  });
}

/** The first author as the row draws it, which a screen reader is told apart from it. */
function authorIn(row: Locator, name: string): Locator {
  return row.locator("[aria-hidden]").getByText(name, { exact: true });
}

for (const width of [360, 440] as const) {
  test(`keeps Needs approval rows within ${String(width)}px with what is asked whole and long bot names cut`, async ({
    page,
  }) => {
    const table = await openTable(page, width);

    for (const asked of ["New skill", "2 changes", "Update"])
      await expectWhole(table.getByText(asked, { exact: true }));

    const competingRow = rowOf(table, "review-rules");
    const bot = authorIn(competingRow, LONG_BOT_NAME);
    await expect(bot).toBeVisible();
    const botMeasure = await measureOf(bot);
    expect(botMeasure.textOverflow).toBe("ellipsis");
    expect(botMeasure.scrollWidth).toBeGreaterThan(botMeasure.clientWidth);
    const rowBox = await boxOf(competingRow);
    for (const whole of ["+1", "25m"]) {
      const text = competingRow.getByText(whole, { exact: true });
      await expectWhole(text);
      const textBox = await boxOf(text);
      expect(textBox.x + textBox.width).toBeLessThanOrEqual(
        rowBox.x + rowBox.width,
      );
    }
  });
}

/** Ticks a skill, and gives the bar that comes with the first tick. */
async function tickOne(page: Page, table: Locator): Promise<Locator> {
  await table.getByRole("checkbox", { name: "Select release-gate" }).click();
  return page.getByRole("group", { name: "Selected" });
}

const BAR_BUTTONS = ["Review with an agent", "Decline", "Approve"] as const;

test("wraps the bar of what is ticked at a 276px pane width with its count and its buttons whole", async ({
  page,
}) => {
  const table = await openTable(page, 276);

  const bar = await tickOne(page, table);

  await expectWhole(bar.getByText("1 selected", { exact: true }));
  await expectWhole(table);
  const barBox = await boxOf(bar);
  for (const name of BAR_BUTTONS) {
    const button = bar.getByRole("button", { name, exact: true });
    await expectWhole(button);
    const { x, width } = await boxOf(button);
    expect(x + width).toBeLessThanOrEqual(barBox.x + barBox.width);
  }
});

for (const width of [360, 520] as const) {
  test(`keeps Review all with an agent whole over the table, within a ${String(width)}px pane`, async ({
    page,
  }) => {
    const table = await openTable(page, width);
    const review = page.getByRole("button", {
      name: "Review all with an agent",
    });

    await expectWhole(review);

    const [tableBox, reviewBox] = [await boxOf(table), await boxOf(review)];
    expect(reviewBox.y + reviewBox.height).toBeLessThanOrEqual(tableBox.y);
    expect(reviewBox.x).toBeGreaterThanOrEqual(tableBox.x);
    expect(reviewBox.x + reviewBox.width).toBeLessThanOrEqual(
      tableBox.x + tableBox.width + 1,
    );
  });
}

test("holds the count at the left of the bar, and Review with an agent, Decline and Approve at its right on one line", async ({
  page,
}) => {
  const table = await openTable(page, 900);

  const bar = await tickOne(page, table);

  const barBox = await boxOf(bar);
  const count = await boxOf(bar.getByText("1 selected", { exact: true }));
  const boxes = await Promise.all(
    BAR_BUTTONS.map((name) => boxOf(bar.getByRole("button", { name }))),
  );
  expect(count.x - barBox.x).toBeLessThan(barBox.width / 4);
  expect(boxes[0].x).toBeGreaterThan(barBox.x + barBox.width / 2);
  expect(boxes.map(({ x }) => x)).toEqual(
    boxes.map(({ x }) => x).sort((one, other) => one - other),
  );
  for (const box of boxes)
    expect(
      Math.abs(box.y + box.height / 2 - (count.y + count.height / 2)),
    ).toBeLessThanOrEqual(2);
});

for (const width of [440, 640, 760, 900] as const) {
  test(`keeps a short repository name whole on an update's row at ${String(width)}px`, async ({
    page,
  }) => {
    const table = await openTable(page, width);

    // The element around the words, which would cut them.
    await expectWhole(
      authorIn(rowOf(table, "format-rules"), "acme/kit").locator("xpath=.."),
    );
  });
}

/** What each skill's row says under its name. */
const LINES = {
  "release-gate":
    "Verify release notes and compliance checklist before tagging.",
  "review-rules": `From ${LONG_BOT_NAME} and acme/kit.`,
  "format-rules": "Consistent code formatting guidance.",
} as const;

for (const width of [640, 760, 900] as const) {
  test(`gives every line under a skill's name in Needs approval readable width without overflow at ${String(width)}px`, async ({
    page,
  }) => {
    const table = await openTable(page, width);
    const tableBox = await boxOf(table);

    for (const [skill, line] of Object.entries(LINES)) {
      const row = rowOf(table, skill);
      await expectWhole(row);
      const text = row.getByText(line, { exact: true });
      await expect(text).toBeVisible();
      expect((await measureOf(text)).clientWidth).toBeGreaterThanOrEqual(60);
      for (const box of [await boxOf(row), await boxOf(text)])
        expect(box.x + box.width).toBeLessThanOrEqual(
          tableBox.x + tableBox.width + 1,
        );
    }
  });
}
