import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";

// Under the Skills table's 36rem breakpoint a row is stacked: the skill's name
// beside its bin, and under them who gets it, its source and its mode, on as
// many lines as they need. The `skill-table-narrow` fixture mounts the real
// `SkillListTab` over one skill with long words in every column; `?width=` is
// the list's width in px.

const WIDTHS_UNDER_36REM = [360, 440, 560] as const;
const TASK_NAME = "Quarterly release automation pipeline";
const SOURCE = "acme-platform-engineering/agent-skills-collection";

async function openRow(page: Page, width: number) {
  await page.goto(`${fixture("skill-table-narrow")}?width=${String(width)}`);
  const table = page.getByRole("table", { name: "Skills" });
  const name = page.getByRole("button", {
    name: "incident-triage",
    exact: true,
  });
  const row = table.getByRole("row").filter({ has: name });
  await expect(row).toBeVisible();
  return {
    table,
    row,
    name,
    description: row.getByText(/^Sort the incoming incident reports/),
    who: row.getByText(TASK_NAME, { exact: true }),
    // The element around the words, which run out of it where they are cut.
    source: row.getByText(SOURCE, { exact: true }).locator("xpath=.."),
    mode: row.getByRole("combobox", { name: "Mode of incident-triage" }),
    bin: row.getByRole("button", { name: "Delete incident-triage" }),
  };
}

/** How far the element's content runs past its own box. */
function overflowOf(locator: Locator): Promise<number> {
  return locator.evaluate(
    (element) => element.scrollWidth - element.clientWidth,
  );
}

for (const width of WIDTHS_UNDER_36REM) {
  test(`gives the name the row's width beside the bin, with who gets it, the source and the mode under them, in a ${String(width)}px list`, async ({
    page,
  }) => {
    const row = await openRow(page, width);
    const [rowBox, name, description, who, source, mode, bin] =
      await Promise.all(
        [
          row.row,
          row.name,
          row.description,
          row.who,
          row.source,
          row.mode,
          row.bin,
        ].map(boxOf),
      );

    expect(await overflowOf(row.name)).toBeLessThanOrEqual(0);
    // The bin is beside the name, at the row's end, and the name's column runs
    // up to it.
    expect(rowBox.x + rowBox.width - (bin.x + bin.width)).toBeLessThanOrEqual(
      16,
    );
    expect(bin.y).toBeLessThan(name.y + name.height);
    expect(description.x + description.width).toBeLessThanOrEqual(bin.x);
    expect(bin.x - (description.x + description.width)).toBeLessThanOrEqual(24);
    // Under the name's two lines, one after the other, with the repository's
    // name whole and the mode at the row's end.
    expect(who.y).toBeGreaterThanOrEqual(
      description.y + description.height - 1,
    );
    expect(source.y).toBeGreaterThanOrEqual(who.y + who.height - 1);
    expect(await overflowOf(row.source)).toBeLessThanOrEqual(0);
    expect(mode.y + mode.height).toBeGreaterThan(source.y);
    expect(rowBox.x + rowBox.width - (mode.x + mode.width)).toBeLessThanOrEqual(
      16,
    );
    if (mode.y < source.y + source.height)
      expect(mode.x).toBeGreaterThanOrEqual(source.x + source.width);
    // Nothing runs over the edge.
    expect(await overflowOf(row.table)).toBeLessThanOrEqual(0);
    for (const box of [who, source, mode, bin])
      expect(box.x + box.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
  });
}

test("stands who gets it, the source and the mode beside the name in a list wider than 36rem", async ({
  page,
}) => {
  const row = await openRow(page, 720);
  const [name, description, ...cells] = await Promise.all(
    [row.name, row.description, row.who, row.source, row.mode, row.bin].map(
      boxOf,
    ),
  );

  let before = description;
  for (const cell of cells) {
    expect(cell.y).toBeLessThan(description.y + description.height);
    expect(cell.y + cell.height).toBeGreaterThan(name.y);
    expect(cell.x).toBeGreaterThanOrEqual(before.x + before.width);
    before = cell;
  }
  expect(await overflowOf(row.table)).toBeLessThanOrEqual(0);
});
