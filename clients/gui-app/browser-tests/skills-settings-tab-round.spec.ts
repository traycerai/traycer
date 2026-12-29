import { expect, test, type Page } from "@playwright/test";

import { boxOf } from "./support/fixtures.ts";
import {
  openSkillsSettings,
  PERSONAL_ENVIRONMENT,
} from "./support/skills-settings.ts";

// SETTINGS > SKILLS, IN REAL CHROME: the page's Sources tab, where Tab goes on
// it and how the answer of Check now stands in a narrow window.
//
// While agents can't add or edit skills, "Updates from GitHub still arrive."
// stands in place of how their new skills start, which stays in the page, only
// invisible, with its picker in it. Neither that picker nor the tab's panel may
// be a stop, and nothing under them moves as the switch is pressed. All of it
// hangs on CSS and on the browser's own Tab, which jsdom doesn't have, so the
// fixture is the real Settings modal (`settings-modal-only`) on its real Skills
// page.

test.use({ viewport: { width: 1280, height: 800 } });

const HANDLE = "acme/skills";

const OWN_SKILL = {
  skillId: "notes",
  owner: { kind: "user", name: null },
  mode: "self_evolving",
  reviewer: true,
  shared: "notes-v1",
  inUse: {
    version: "notes-v1",
    name: "notes",
    description: null,
    places: [{ kind: "environment" }],
    changedAt: 1,
  },
  waiting: [],
};

const FOLLOWED = {
  sourceId: "repo-skills",
  owner: "acme",
  repo: "skills",
  refKind: "branch",
  ref: "main",
  subpath: "",
  follow: { places: [{ kind: "environment" }] },
  mayPropose: true,
  skills: [],
  lastCheckedAt: null,
  failure: null,
};

/** Agents can't add or edit skills. */
const AGENTS_ADD_NONE = { agentsChangeSkills: false };

/** A name too long for one line of a narrow window, with the sentence before it. */
const LONG_NAME = {
  ...FOLLOWED,
  owner: "acme-design-systems",
  repo: "playbooks-for-every-product-team",
};

/** Opens the page's Sources tab in Personal, where one repository is followed. `list` says how agents' new skills start. */
async function openSkillSources(
  page: Page,
  list: object,
  repository: object,
): Promise<void> {
  await openSkillsSettings(page, {
    query: "",
    environments: [PERSONAL_ENVIRONMENT],
    pick: { kind: "personal" },
    answers: {
      list: {
        skills: [OWN_SKILL],
        reviewer: true,
        newSkillsMode: "self_evolving",
        ...list,
      },
      "repository/list": { repositories: [repository] },
      "repository/check": {
        added: 1,
        updated: 2,
        removed: 0,
        waiting: 1,
        failures: [],
      },
      deleted: { skills: [] },
      // A press on the switch stays on its way.
      settings: null,
    },
  });
  await page
    .getByRole("dialog")
    .getByRole("tab", { name: "Sources", exact: true })
    .click();
}

test("Tab goes from the Sources tab to the switch and through the table, past the sentence that is out of sight", async ({
  page,
}) => {
  await openSkillSources(page, AGENTS_ADD_NONE, FOLLOWED);
  const dialog = page.getByRole("dialog");
  const tab = dialog.getByRole("tab", { name: "Sources", exact: true });
  await expect(
    dialog.getByText("Updates from GitHub still arrive."),
  ).toBeVisible();
  await expect(tab).toBeFocused();

  // The panel between the tab and the switch is no stop, and nor is the picker
  // of how agents' new skills start, which is out of sight.
  const stops = [
    dialog.getByRole("switch", { name: "Agents can add and edit skills" }),
    dialog.getByRole("combobox", {
      name: `What becomes of new skills from ${HANDLE}`,
    }),
    dialog.getByRole("button", {
      name: `Who gets it, new skills from ${HANDLE}`,
    }),
    dialog.getByRole("button", { name: `More for ${HANDLE}` }),
    dialog.getByRole("combobox", {
      name: "What becomes of new skills from Traycer",
    }),
  ];
  for (const next of stops) {
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
  }

  for (const before of [...stops].reverse().slice(1).concat(tab)) {
    await page.keyboard.press("Shift+Tab");
    await expect(before).toBeFocused();
  }
});

test("leaves the word before a picker in a sentence uncovered as the keyboard comes to it", async ({
  page,
}) => {
  await openSkillSources(page, { agentsChangeSkills: true }, FOLLOWED);
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("tab", { name: "Sources", exact: true }),
  ).toBeFocused();
  const picker = dialog.getByRole("combobox", {
    name: "How new skills from agents start",
  });
  const { x, y, height } = await boxOf(picker);
  // The picker's box begins where the word before it ends, and its edge may lie between two pixels.
  const wordsEnd = { x: Math.floor(x) - 4, y, width: 3, height };
  const before = await page.screenshot({ clip: wordsEnd });

  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(picker).toBeFocused();
  // The ring is there.
  await expect(picker).toHaveCSS("box-shadow", /0px 0px 0px 3px/);
  expect((await page.screenshot({ clip: wordsEnd })).equals(before)).toBe(true);
});

test("shows the whole answer of Check now in a narrow window, under the facts where it has no room", async ({
  page,
}) => {
  await page.setViewportSize({ width: 400, height: 800 });
  await openSkillSources(page, AGENTS_ADD_NONE, FOLLOWED);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: `More for ${HANDLE}` }).click();
  await page.getByRole("menuitem", { name: /^Check now/ }).click();

  const answer = dialog.getByRole("status").filter({ hasText: "to approve" });
  const words = answer.getByText("1 added, 2 applied, 1 to approve", {
    exact: true,
  });
  await expect(words).toBeInViewport({ ratio: 1 });
  // Nothing of it is cut off.
  expect(
    await words.evaluate(
      (element) => element.scrollWidth - element.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  const [wordsBox, factBox] = await Promise.all([
    boxOf(words),
    boxOf(answer.locator("xpath=preceding-sibling::*[1]")),
  ]);
  expect(wordsBox.y).toBeGreaterThanOrEqual(factBox.y + factBox.height - 1);
});

for (const width of [1280, 760, 400]) {
  test(`keeps the table where it is as the switch is pressed, at ${String(width)}px, also under a sentence that wraps`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const picked = { newSkillsIn: { sourceId: LONG_NAME.sourceId } };
    const table = page.getByRole("dialog").getByRole("table", {
      name: "Sources",
    });
    const sentence = page
      .getByRole("dialog")
      .getByText("New skills from agents start as");
    const arrives = page
      .getByRole("dialog")
      .getByText("Updates from GitHub still arrive.");

    await openSkillSources(
      page,
      { ...picked, agentsChangeSkills: true },
      LONG_NAME,
    );
    await expect(sentence).toBeVisible();
    await expect(arrives).toBeHidden();
    const on = await boxOf(table);

    await page
      .getByRole("switch", { name: "Agents can add and edit skills" })
      .click();
    await expect(arrives).toBeVisible();
    await expect(sentence).toBeHidden();
    expect(await boxOf(table)).toEqual(on);
  });
}

test("says behind the sentence that new skills can't be saved, and why on a press, where Traycer can't write to their repository", async ({
  page,
}) => {
  await page.setViewportSize({ width: 400, height: 800 });
  await openSkillSources(
    page,
    {
      agentsChangeSkills: true,
      newSkillsIn: { sourceId: LONG_NAME.sourceId },
    },
    { ...LONG_NAME, mayPropose: false },
  );
  const dialog = page.getByRole("dialog");
  const mark = dialog.getByRole("button", {
    name: "New skills can't be saved",
  });
  const picker = dialog.getByRole("combobox", {
    name: "How new skills from agents start",
  });
  await expect(mark).toBeInViewport({ ratio: 1 });
  const [markBox, pickerBox, tableBox] = await Promise.all([
    boxOf(mark),
    boxOf(picker),
    boxOf(dialog.getByRole("table", { name: "Sources" })),
  ]);
  expect(markBox.y + markBox.height).toBeGreaterThan(pickerBox.y);
  expect(markBox.y + markBox.height).toBeLessThanOrEqual(tableBox.y);

  await mark.click();
  await expect(
    page
      .getByRole("tooltip")
      .getByText(
        "Traycer can't write to acme-design-systems/playbooks-for-every-product-team.",
      ),
  ).toBeVisible();
});
