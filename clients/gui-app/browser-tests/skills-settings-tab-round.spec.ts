import { expect, test, type Page } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";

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
  await page.goto(
    `${fixture("settings-modal-only")}?kind=settings&section=skills&theme=dark`,
  );
  await page.waitForFunction("window.__settingsModalOnly?.ready === true");
  await page.evaluate(`(async () => {
    const { getHostBindingSnapshot } = await import("/src/lib/host/runtime.ts");
    const { useAuthStore } = await import("/src/stores/auth/auth-store.ts");
    const { fakeEnvironmentCloud } = await import("/src/components/settings/host-scope/__tests__/host-access-test-support.ts");
    const { useSettingsEnvironmentPickStore } = await import("/src/stores/settings/settings-environment-pick-store.ts");
    const { auth } = getHostBindingSnapshot();
    const userId = "keyboard-viewer";
    const { cloud } = fakeEnvironmentCloud(() => ({ status: 404, body: {} }));
    auth.environmentCloud = () => cloud;
    auth.listEnvironments = async () => ({ kind: "ok", list: { environments: [
      { environmentId: "env-personal", ownerKind: "user", ownerId: userId, roomId: "room-personal", label: "Personal" },
    ] } });
    const answers = {
      list: {
        skills: [${JSON.stringify(MADE_HERE)}],
        reviewer: true,
        newSkillsMode: "self_evolving",
        agentsChangeSkills: false,
      },
      "repository/list": { repositories: [${JSON.stringify(FOLLOWED)}] },
      "repository/check": { added: 1, updated: 2, removed: 0, waiting: 1, failures: [] },
      deleted: { skills: [] },
    };
    auth.skillsRequest = async (route) =>
      route in answers
        ? { kind: "answered", status: 200, text: JSON.stringify(answers[route]) }
        : { kind: "no_response" };
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId, username: "Keyboard" },
    });
    useSettingsEnvironmentPickStore.getState().setPick({ kind: "personal" });
  })()`);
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
