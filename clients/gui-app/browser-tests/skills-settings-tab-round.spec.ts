import { expect, test, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// SETTINGS > SKILLS, IN REAL CHROME: where Tab goes on the page's Settings tab.
//
// With skills off, everything after the switch is `inert`, so the switch is
// the window's last stop. The folder field goes away as Tab leaves it. Only a
// real browser moves the keyboard by itself, so the fixture is the real
// Settings modal (`settings-modal-only`) on its real Skills page.

test.use({ viewport: { width: 1280, height: 800 } });

/** Opens the page's Settings tab in Personal, which holds `list` and `repositories`. */
async function openSkillsSettings(
  page: Page,
  held: { readonly list: object; readonly repositories: readonly object[] },
): Promise<void> {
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
      list: { skills: [], reviewer: true, newSkillsMode: "self_evolving", ...${JSON.stringify(held.list)} },
      "repository/list": { repositories: ${JSON.stringify(held.repositories)} },
      deleted: { skills: [] },
      activity: { skills: [], readAt: 1, seenUpTo: null },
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
    .getByRole("tab", { name: "Settings", exact: true })
    .click();
}

test("Tab goes round the Settings window past what is locked while skills are off", async ({
  page,
}) => {
  await openSkillsSettings(page, {
    list: { skillsOn: false },
    repositories: [],
  });
  const dialog = page.getByRole("dialog");
  const skills = dialog.getByRole("switch", { name: "Skills" });
  const firstControl = page
    .locator('[data-slot="dialog-content"] > header button:visible')
    .first();
  await skills.focus();
  await expect(skills).toBeFocused();

  await page.keyboard.press("Tab");
  await expect(firstControl).toBeFocused();

  await page.keyboard.press("Shift+Tab");
  await expect(skills).toBeFocused();

  // The open tab comes before the switch: the panel between them is no stop.
  await page.keyboard.press("Shift+Tab");
  await expect(
    dialog.getByRole("tab", { name: "Settings", exact: true }),
  ).toBeFocused();
});

test("Tab goes on from the folder field, both ways, also when nothing was typed in it", async ({
  page,
}) => {
  await openSkillsSettings(page, {
    list: { newSkillsIn: { sourceId: "repo-skills", folder: null } },
    repositories: [
      {
        sourceId: "repo-skills",
        owner: "acme",
        repo: "skills",
        refKind: "branch",
        ref: "main",
        subpath: "",
        follow: { newSkillsFolder: "skills" },
        mayPropose: true,
        skills: [],
        lastCheckedAt: null,
        failure: null,
      },
    ],
  });
  const dialog = page.getByRole("dialog");
  const change = dialog.getByRole("button", { name: "Change the folder" });
  const field = dialog.getByRole("textbox", { name: "Folder" });

  await change.click();
  await expect(field).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(field).toHaveCount(0);
  await expect(
    dialog.getByRole("combobox", { name: "From a followed repository" }),
  ).toBeFocused();

  await change.click();
  await expect(field).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(field).toHaveCount(0);
  await expect(
    dialog.getByRole("combobox", { name: "Made here" }),
  ).toBeFocused();
});
