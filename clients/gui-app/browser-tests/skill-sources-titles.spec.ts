import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf } from "./support/fixtures.ts";
import {
  openSkillsSettings,
  PERSONAL_ENVIRONMENT,
  TEAM_ENVIRONMENT,
} from "./support/skills-settings.ts";

// The titles over the table in Settings > Skills > Sources, which its rows'
// sentences finish: "When a skill is added there", "It starts as …". Where the
// table is too narrow for titles, each sentence says the whole of it. Both hang
// on the table's own width, in the real Settings window and on the phone's page
// (`settings-modal-only`). The followed repository has the longest words that a
// row can have.

const TITLE = "When a skill is added there";
const HANDLE = "acme-design-systems/playbooks-for-every-product-team";

const FOLLOWED = {
  sourceId: "repo-playbooks",
  owner: "acme-design-systems",
  repo: "playbooks-for-every-product-team",
  refKind: "branch",
  ref: "main",
  subpath: "",
  follow: { places: [{ kind: "all_users" }], agentsPropose: true },
  mayPropose: true,
  skills: [],
  lastCheckedAt: null,
  failure: null,
};

const IMPORTED = {
  ...FOLLOWED,
  sourceId: "repo-library",
  owner: "acme",
  repo: "library",
  follow: null,
};

const PHONE = "&phone=1&path=/settings/skills";

async function openSources(
  page: Page,
  window: { readonly width: number; readonly height: number },
  query: string,
): Promise<Locator> {
  await page.setViewportSize(window);
  await openSkillsSettings(page, {
    query,
    environments: [PERSONAL_ENVIRONMENT, TEAM_ENVIRONMENT],
    pick: { kind: "team", environmentId: TEAM_ENVIRONMENT.environmentId },
    answers: {
      list: { skills: [], reviewer: true, newSkillsMode: "self_evolving" },
      "repository/list": { repositories: [FOLLOWED, IMPORTED] },
      deleted: { skills: [] },
    },
  });
  await page.getByRole("tab", { name: "Sources", exact: true }).click();
  const table = page.getByRole("table", { name: "Sources" });
  await expect(table).toBeVisible();
  return table;
}

function rowOf(table: Locator, name: string): Locator {
  return table.getByRole("row").filter({ hasText: name });
}

/** What a screen reader has: the titles once, and in each row the sentence that finishes them. The browser leaves the word a picker stands on out of a cell's name. */
async function expectSaidOnce(table: Locator): Promise<void> {
  await expect(table.getByRole("columnheader")).toHaveText([
    "Source",
    TITLE,
    "More",
  ]);
  await expect(
    rowOf(table, HANDLE).getByRole("cell").nth(1),
  ).toHaveAccessibleName(
    /^It starts as .*and reaches Acme and everyone's Personal$/,
  );
  await expect(
    rowOf(table, "acme/library").getByRole("cell").nth(1),
  ).toHaveAccessibleName("It doesn't arrive by itself.");
  await expect(
    rowOf(table, "Traycer built-in").getByRole("cell").nth(1),
  ).toHaveAccessibleName("It is");
}

test("has titles over the names and over the sentences, which finish the second", async ({
  page,
}) => {
  const table = await openSources(page, { width: 1144, height: 800 }, "");

  await expectSaidOnce(table);
  const title = table.getByRole("columnheader", { name: TITLE });
  const sentence = rowOf(table, HANDLE).getByRole("cell").nth(1);
  const [titleBox, sentenceBox, sourceBox, nameBox] = await Promise.all([
    boxOf(title),
    boxOf(sentence),
    boxOf(table.getByRole("columnheader", { name: "Source" })),
    boxOf(rowOf(table, HANDLE).getByText(HANDLE).first()),
  ]);
  expect(titleBox.x).toBeCloseTo(sentenceBox.x, 0);
  expect(titleBox.y + titleBox.height).toBeLessThanOrEqual(sentenceBox.y);
  // The words of "Source" begin where the names do, past the pictures.
  const padding = await table
    .getByRole("columnheader", { name: "Source" })
    .evaluate((element) => parseFloat(getComputedStyle(element).paddingLeft));
  expect(sourceBox.x + padding).toBeCloseTo(nameBox.x, 0);
  await expect(sentence.getByText(`${TITLE}, it`)).toBeHidden();
});

test("says the whole sentence in each row on a phone, where there is no room for titles", async ({
  page,
}) => {
  const table = await openSources(page, { width: 400, height: 800 }, PHONE);

  await expectSaidOnce(table);
  for (const [name, words] of [
    [HANDLE, `${TITLE}, it starts as`],
    ["acme/library", `${TITLE}, it doesn't arrive by itself.`],
    ["Traycer built-in", `${TITLE}, it is`],
  ])
    await expect(rowOf(table, name).getByText(words)).toBeVisible();
  // Only a screen reader has the titles.
  expect(
    (
      await boxOf(
        table.getByRole("columnheader", { name: TITLE }).locator("xpath=../.."),
      )
    ).height,
  ).toBeLessThanOrEqual(1);
});

test("shows the full repository name above its menu when the row stacks", async ({
  page,
}) => {
  // The full-width panel needs no allowance for a 195px sidebar.
  const table = await openSources(page, { width: 125, height: 800 }, "");
  const row = rowOf(table, HANDLE);
  const name = row.getByText(HANDLE, { exact: true }).first();
  const menu = row.getByRole("button", { name: `More for ${HANDLE}` });
  const title = await boxOf(name);
  expect((await boxOf(menu)).y).toBeGreaterThanOrEqual(title.y + title.height);
  expect(
    await name.evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBeLessThanOrEqual(0);
});

for (const { width, query } of [
  { width: 1144, query: "" },
  { width: 760, query: "" },
  { width: 400, query: PHONE },
]) {
  test(`keeps the longest words of a row inside the table at ${String(width)}px`, async ({
    page,
  }) => {
    const table = await openSources(page, { width, height: 800 }, query);
    const row = rowOf(table, HANDLE);

    const box = await boxOf(table);
    for (const control of [
      row.getByRole("combobox"),
      row.getByRole("button", { name: /^Who gets it/ }),
      row.getByRole("button", { name: `More for ${HANDLE}` }),
    ]) {
      const { x, width: wide } = await boxOf(control);
      expect(x).toBeGreaterThanOrEqual(box.x);
      expect(x + wide).toBeLessThanOrEqual(box.x + box.width);
    }
    expect(
      await table.evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
  });
}
