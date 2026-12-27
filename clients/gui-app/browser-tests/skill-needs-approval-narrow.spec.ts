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

test("wraps the Needs approval header cleanly at a 276px pane width without truncating the selection count", async ({
  page,
}) => {
  const table = await openTable(page, 276);

  await table.getByRole("checkbox", { name: "Select release-gate" }).click();

  await expectWhole(table.getByText("1 selected", { exact: true }));
  await expectWhole(table);
  const tableBox = await boxOf(table);
  for (const name of ["Review with an agent", "Decline", "Approve"]) {
    const button = table.getByRole("button", { name, exact: true });
    await expectWhole(button);
    const { x, width } = await boxOf(button);
    expect(x + width).toBeLessThanOrEqual(tableBox.x + tableBox.width);
  }
});

for (const width of [360, 520] as const) {
  test(`keeps Review with an agent whole over the table, within a ${String(width)}px pane`, async ({
    page,
  }) => {
    const table = await openTable(page, width);
    const review = page.getByRole("button", { name: "Review with an agent" });

    await expectWhole(review);

    const [tableBox, reviewBox] = [await boxOf(table), await boxOf(review)];
    expect(reviewBox.y + reviewBox.height).toBeLessThanOrEqual(tableBox.y);
    expect(reviewBox.x).toBeGreaterThanOrEqual(tableBox.x);
    expect(reviewBox.x + reviewBox.width).toBeLessThanOrEqual(
      tableBox.x + tableBox.width + 1,
    );
  });
}

test("holds select-all at the left of the header and Review with an agent, Decline and Accept at its right once a row is ticked", async ({
  page,
}) => {
  const table = await openTable(page, 900);
  await table.getByRole("checkbox", { name: "Select release-gate" }).click();

  const tableBox = await boxOf(table);
  const boxes = await Promise.all(
    [
      table.getByRole("checkbox", { name: "Clear selection" }),
      table.getByRole("button", { name: "Review with an agent" }),
      table.getByRole("button", { name: "Decline" }),
      table.getByRole("button", { name: "Approve" }),
    ].map(boxOf),
  );
  const [select, review, decline, accept] = boxes;
  expect(select.x - tableBox.x).toBeLessThan(tableBox.width / 4);
  expect(review.x).toBeGreaterThan(tableBox.x + tableBox.width / 2);
  expect(decline.x).toBeGreaterThan(review.x);
  expect(accept.x).toBeGreaterThan(decline.x);
  for (const box of boxes)
    expect(
      Math.abs(box.y + box.height / 2 - (select.y + select.height / 2)),
    ).toBeLessThanOrEqual(2);
});

for (const width of [440, 640, 760, 900] as const) {
  test(`keeps a short repository name whole on an update's row at ${String(width)}px`, async ({
    page,
  }) => {
    const table = await openTable(page, width);

    await expectWhole(authorIn(rowOf(table, "format-rules"), "acme/kit"));
  });
}

/** What each skill's row says under its name. */
const LINES = {
  "release-gate":
    "Verify release notes and compliance checklist before tagging.",
  "review-rules": `${LONG_BOT_NAME} and acme/kit each changed it.`,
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
