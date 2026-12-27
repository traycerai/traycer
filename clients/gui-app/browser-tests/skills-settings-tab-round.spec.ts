import { expect, test, type Page } from "@playwright/test";

import { boxOf } from "./support/fixtures.ts";
import {
  openSkillsSettings,
  PERSONAL_ENVIRONMENT,
} from "./support/skills-settings.ts";

// SETTINGS > SKILLS, IN REAL CHROME: the page's Sources tab, where Tab goes on
// it and how the answer of Check now stands in a narrow window.
//
// While agents can't add or edit skills, "Agents add no skills right now."
// stands in place of the sentence of "Made here", which stays in the page,
// only invisible, with its picker in it. Neither that picker nor the tab's
// panel may be a stop. Both hang on CSS and on the browser's own Tab, which
// jsdom doesn't have, so the fixture is the real Settings modal
// (`settings-modal-only`) on its real Skills page.

test.use({ viewport: { width: 1280, height: 800 } });

const HANDLE = "acme/skills";

/** A skill made here, so that "Made here" has a count to press. */
const MADE_HERE = {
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

/** Opens the page's Sources tab in Personal, where agents can't add or edit skills and one repository is followed. */
async function openSkillSources(page: Page): Promise<void> {
  await openSkillsSettings(page, {
    query: "",
    environments: [PERSONAL_ENVIRONMENT],
    pick: { kind: "personal" },
    answers: {
      list: {
        skills: [MADE_HERE],
        reviewer: true,
        newSkillsMode: "self_evolving",
        agentsChangeSkills: false,
      },
      "repository/list": { repositories: [FOLLOWED] },
      "repository/check": {
        added: 1,
        updated: 2,
        removed: 0,
        waiting: 1,
        failures: [],
      },
      deleted: { skills: [] },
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
  await openSkillSources(page);
  const dialog = page.getByRole("dialog");
  const tab = dialog.getByRole("tab", { name: "Sources", exact: true });
  await expect(
    dialog.getByText("Agents add no skills right now."),
  ).toBeVisible();
  await expect(tab).toBeFocused();

  // The panel between the tab and the switch is no stop, and nor is the picker
  // of "Made here", which is out of sight.
  const stops = [
    dialog.getByRole("switch", { name: "Agents can add and edit skills" }),
    dialog.getByRole("button", { name: "1 skill", exact: true }),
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

test("shows the whole answer of Check now in a narrow window, under the facts where it has no room", async ({
  page,
}) => {
  await page.setViewportSize({ width: 400, height: 800 });
  await openSkillSources(page);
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
