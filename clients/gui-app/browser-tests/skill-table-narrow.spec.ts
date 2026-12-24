import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";

// Under the Skills table's 36rem breakpoint a row is two columns, the skill's
// name beside when it last changed, and who gets it stands with its source on a
// line under them. The `skill-table-narrow` fixture mounts the real
// `SkillListTab` over one skill with long words in every column; `?width=` is
// the list's width in px.

const WIDTHS_UNDER_36REM = [360, 440, 560] as const;
const TASK_NAME = "Quarterly release automation pipeline";
const SOURCE = "acme-platform-engineering/agent-skills-collection";

async function openRow(page: Page, width: number) {
  await page.goto(`${fixture("skill-table-narrow")}?width=${String(width)}`);
  const table = page.getByRole("table", { name: "Skills" });
  const row = table.getByRole("button", { name: /^incident-triage/ });
  await expect(row).toBeVisible();
  return {
    table,
    row,
    name: row.getByText("incident-triage", { exact: true }),
    description: row.getByText(/^Sort the incoming incident reports/),
    who: row.getByText(TASK_NAME, { exact: true }),
    source: row.getByText(SOURCE, { exact: true }),
    // When it last changed: the picture of who, then how long ago.
    picture: row.getByTestId("person-avatar"),
    age: row.getByText("1h", { exact: true }),
  };
}

/** How far the element's content runs past its own box. */
function overflowOf(locator: Locator): Promise<number> {
  return locator.evaluate(
    (element) => element.scrollWidth - element.clientWidth,
  );
}

for (const width of WIDTHS_UNDER_36REM) {
  test(`gives the name the row's width beside the time, with who gets it and the source on a line under them, in a ${String(width)}px list`, async ({
    page,
  }) => {
    const row = await openRow(page, width);
    const [rowBox, name, description, who, source, picture, age] =
      await Promise.all(
        [
          row.row,
          row.name,
          row.description,
          row.who,
          row.source,
          row.picture,
          row.age,
        ].map(boxOf),
      );

    expect(await overflowOf(row.name)).toBeLessThanOrEqual(0);
    // The time is beside the name, at the row's end, and the name's column
    // runs up to it.
    expect(rowBox.x + rowBox.width - (age.x + age.width)).toBeLessThanOrEqual(
      16,
    );
    expect(age.y).toBeLessThan(name.y + name.height);
    expect(description.x + description.width).toBeLessThanOrEqual(picture.x);
    expect(picture.x - (description.x + description.width)).toBeLessThanOrEqual(
      24,
    );
    // One line under the name's two holds both.
    expect(who.y).toBeGreaterThanOrEqual(
      description.y + description.height - 1,
    );
    expect(Math.abs(source.y - who.y)).toBeLessThanOrEqual(4);
    expect(source.x).toBeGreaterThan(who.x + who.width);
    // Nothing runs over the edge.
    expect(await overflowOf(row.table)).toBeLessThanOrEqual(0);
    for (const box of [who, source, age])
      expect(box.x + box.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
  });
}

test("stands who gets it and the source beside the name in a list wider than 36rem", async ({
  page,
}) => {
  const row = await openRow(page, 720);
  const [name, description, who, source] = await Promise.all(
    [row.name, row.description, row.who, row.source].map(boxOf),
  );

  for (const cell of [who, source]) {
    expect(cell.y).toBeLessThan(description.y + description.height);
    expect(cell.y + cell.height).toBeGreaterThan(name.y);
  }
  expect(who.x).toBeGreaterThanOrEqual(description.x + description.width);
  expect(source.x).toBeGreaterThan(who.x + who.width);
  expect(await overflowOf(row.table)).toBeLessThanOrEqual(0);
});
