import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// Under the Skills list's 28rem breakpoint a row is two columns: the skill's
// name, then who changed it. The name's column is sized to the name first, so
// a long-named bot that made the last change gets the rest of the row and is
// cut at its end, and never takes the name's room. The real `SkillListTab` is
// mounted by the `skill-list-narrow` fixture over one skill whose last change
// came from a bot named "Quarterly release notes and compliance documentation
// coordinator", 1 hour ago; `?width=` is the list's width in px.
//
// The page also mounts the real Needs approval panel over three waiting skills,
// at the same width.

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

    for (const kindLabel of ["New skill", "2 changes", "Update · acme/kit"]) {
      const kind = section.getByText(kindLabel, { exact: true });
      await expect(kind).toBeVisible();
      const kindMeasure = await measureOf(kind);
      expect(kindMeasure.clientWidth).toBeGreaterThan(0);
      expect(kindMeasure.scrollWidth).toBeLessThanOrEqual(
        kindMeasure.clientWidth,
      );
    }

    const competingRow = section.getByRole("button", {
      name: /review-rules/,
    });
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

test("wraps the Needs approval header cleanly at a 276px pane width without truncating the selection count", async ({
  page,
}) => {
  await page.goto(`${fixture("skill-list-narrow")}?width=276`);
  const section = page.getByRole("region", { name: "Needs approval" });
  await expect(section).toBeVisible();

  const sectionMeasure = await measureOf(section);
  expect(sectionMeasure.scrollWidth).toBeLessThanOrEqual(
    sectionMeasure.clientWidth,
  );

  await section.getByRole("checkbox", { name: "Select release-gate" }).click();
  const selected = section.getByText("1 selected", { exact: true });
  await expect(selected).toBeVisible();
  const selectedMeasure = await measureOf(selected);
  expect(selectedMeasure.clientWidth).toBeGreaterThan(0);
  expect(selectedMeasure.scrollWidth).toBeLessThanOrEqual(
    selectedMeasure.clientWidth,
  );
  const afterSelectMeasure = await measureOf(section);
  expect(afterSelectMeasure.scrollWidth).toBeLessThanOrEqual(
    afterSelectMeasure.clientWidth,
  );
});

test("collapses Review with an agent to icon-only at 520px without overflowing", async ({
  page,
}) => {
  await page.goto(`${fixture("skill-list-narrow")}?width=520`);
  const section = page.getByRole("region", { name: "Needs approval" });
  await expect(section).toBeVisible();

  const sectionMeasure = await measureOf(section);
  expect(sectionMeasure.scrollWidth).toBeLessThanOrEqual(
    sectionMeasure.clientWidth,
  );

  const agentButton = section.getByRole("button", {
    name: "Review with an agent",
  });
  await expect(agentButton).toBeVisible();
  const labelBox = await boxOf(agentButton.locator("span"));
  expect(labelBox.width).toBeLessThanOrEqual(1);
  expect(labelBox.height).toBeLessThanOrEqual(1);
  const sectionBox = await boxOf(section);
  const buttonBox = await boxOf(agentButton);
  expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(
    sectionBox.x + sectionBox.width + 1,
  );
});

test("holds select-all at the left of the header and Decline, Accept and Review with an agent at its right", async ({
  page,
}) => {
  await page.goto(`${fixture("skill-list-narrow")}?width=900`);
  const section = page.getByRole("region", { name: "Needs approval" });
  const selectAll = section.getByRole("checkbox", {
    name: "Select all waiting changes",
  });
  await expect(selectAll).toBeVisible();

  const sectionBox = await boxOf(section);
  const boxes = [
    await boxOf(selectAll),
    await boxOf(section.getByRole("button", { name: "Decline" })),
    await boxOf(section.getByRole("button", { name: "Accept" })),
    await boxOf(
      section.getByRole("button", { name: "Review with an agent" }),
    ),
  ];
  const [select, decline, accept, review] = boxes;
  expect(select.x - sectionBox.x).toBeLessThan(sectionBox.width / 4);
  expect(decline.x).toBeGreaterThan(sectionBox.x + sectionBox.width / 2);
  expect(accept.x).toBeGreaterThan(decline.x);
  expect(review.x).toBeGreaterThan(accept.x);
  for (const box of boxes)
    expect(
      Math.abs(box.y + box.height / 2 - (select.y + select.height / 2)),
    ).toBeLessThanOrEqual(2);
});

const NEEDS_APPROVAL_DESCRIPTIONS = [
  "Verify release notes and compliance checklist before tagging.",
  "Team review rules with compliance gates.",
  "Consistent code formatting guidance.",
] as const;

for (const width of [440, 640, 760, 900] as const) {
  test(`keeps a short repository name whole on both single-change Update and 2 changes rows at ${String(width)}px`, async ({
    page,
  }) => {
    await page.goto(`${fixture("skill-list-narrow")}?width=${String(width)}`);
    const section = page.getByRole("region", { name: "Needs approval" });
    await expect(section).toBeVisible();

    for (const rowPattern of [/format-rules/, /review-rules/]) {
      const row = section.getByRole("button", { name: rowPattern });
      await expect(row).toBeVisible();
      const author = row.getByText("acme/kit", { exact: true });
      await expect(author).toBeVisible();
      const authorMeasure = await measureOf(author);
      expect(authorMeasure.clientWidth).toBeGreaterThan(0);
      expect(authorMeasure.scrollWidth).toBeLessThanOrEqual(
        authorMeasure.clientWidth,
      );
    }
  });
}

for (const width of [640, 760, 900] as const) {
  test(`gives every Needs approval description readable width without overflow at ${String(width)}px`, async ({
    page,
  }) => {
    await page.goto(`${fixture("skill-list-narrow")}?width=${String(width)}`);
    const section = page.getByRole("region", { name: "Needs approval" });
    await expect(section).toBeVisible();

    const sectionMeasure = await measureOf(section);
    expect(sectionMeasure.scrollWidth).toBeLessThanOrEqual(
      sectionMeasure.clientWidth,
    );
    const sectionBox = await boxOf(section);

    for (const rowPattern of [/release-gate/, /review-rules/, /format-rules/]) {
      const row = section.getByRole("button", { name: rowPattern });
      await expect(row).toBeVisible();
      const rowMeasure = await measureOf(row);
      expect(rowMeasure.scrollWidth).toBeLessThanOrEqual(
        rowMeasure.clientWidth,
      );
      const rowBox = await boxOf(row);
      expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(
        sectionBox.x + sectionBox.width + 1,
      );
    }

    for (const description of NEEDS_APPROVAL_DESCRIPTIONS) {
      const text = section.getByText(description, { exact: true });
      await expect(text).toBeVisible();
      const descMeasure = await measureOf(text);
      expect(descMeasure.clientWidth).toBeGreaterThanOrEqual(60);
      const descBox = await boxOf(text);
      expect(descBox.x + descBox.width).toBeLessThanOrEqual(
        sectionBox.x + sectionBox.width + 1,
      );
    }
  });
}
