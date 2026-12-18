import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// Under the Skills list's 28rem breakpoint a row is two columns: the skill's
// name, then who changed it. The name's column is sized to the name first, so
// a long-named bot that made the last change gets the rest of the row and is
// cut at its end, and never takes the name's room. The real `SkillListTab` is
// mounted by the `skill-list-narrow` fixture over one skill whose last change
// came from a bot named "Quarterly release notes and compliance documentation
// coordinator", 1 hour ago; `?width=` is the list's width in px.

const WIDTHS_UNDER_28REM = [360, 440] as const;
const LONG_BOT_NAME =
  "Quarterly release notes and compliance documentation coordinator";

async function openList(page: Page, width: number): Promise<Locator> {
  await page.goto(`${fixture("skill-list-narrow")}?width=${String(width)}`);
  const row = page
    .getByLabel("Skills")
    .getByRole("button", { name: /^triage/ });
  await expect(row).toHaveCount(1);
  return row;
}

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

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return box;
}

for (const width of WIDTHS_UNDER_28REM) {
  test(`keeps a skill's name whole on its row beside a long-named bot, in a ${String(width)}px list`, async ({
    page,
  }) => {
    const row = await openList(page, width);

    const name = row.getByText("triage", { exact: true });
    await expect(name).toBeVisible();
    const measure = await measureOf(name);
    expect(measure.clientWidth).toBeGreaterThan(0);
    expect(measure.scrollWidth).toBeLessThanOrEqual(measure.clientWidth);
  });

  test(`cuts a long-named bot's byline at its end and keeps its age on the row, in a ${String(width)}px list`, async ({
    page,
  }) => {
    const row = await openList(page, width);

    const bot = row.getByText(LONG_BOT_NAME, { exact: true });
    await expect(bot).toBeVisible();
    const measure = await measureOf(bot);
    expect(measure.textOverflow).toBe("ellipsis");
    expect(measure.scrollWidth).toBeGreaterThan(measure.clientWidth);
    const age = row.getByText(/^\s*·\s*1h\s*$/);
    await expect(age).toBeVisible();
    const rowBox = await boxOf(row);
    const ageBox = await boxOf(age);
    expect(ageBox.x + ageBox.width).toBeLessThanOrEqual(
      rowBox.x + rowBox.width,
    );
  });

  test(`keeps Needs approval rows within ${String(width)}px with whole kind labels and clipped long bot names`, async ({
    page,
  }) => {
    await page.goto(`${fixture("skill-list-narrow")}?width=${String(width)}`);
    const section = page.getByRole("region", { name: "Needs approval" });
    await expect(section).toBeVisible();

    const sectionMeasure = await measureOf(section);
    expect(sectionMeasure.scrollWidth).toBeLessThanOrEqual(
      sectionMeasure.clientWidth,
    );

    for (const kindLabel of ["New skill", "2 changes"]) {
      const kind = section.getByText(kindLabel, { exact: true });
      await expect(kind).toBeVisible();
      const kindMeasure = await measureOf(kind);
      expect(kindMeasure.clientWidth).toBeGreaterThan(0);
      expect(kindMeasure.scrollWidth).toBeLessThanOrEqual(
        kindMeasure.clientWidth,
      );
    }

    const competingRow = section.getByRole("button", { name: /traycer-review/ });
    const bot = competingRow.getByText(LONG_BOT_NAME, { exact: true });
    await expect(bot).toBeVisible();
    const botMeasure = await measureOf(bot);
    expect(botMeasure.textOverflow).toBe("ellipsis");
    expect(botMeasure.scrollWidth).toBeGreaterThan(botMeasure.clientWidth);
    const age = competingRow.getByText(/^\s*·\s*25m\s*$/);
    await expect(age).toBeVisible();
    const rowBox = await boxOf(competingRow);
    const ageBox = await boxOf(age);
    expect(ageBox.x + ageBox.width).toBeLessThanOrEqual(
      rowBox.x + rowBox.width,
    );
  });
}
