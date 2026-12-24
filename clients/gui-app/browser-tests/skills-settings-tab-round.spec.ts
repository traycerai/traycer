import { expect, test, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// SETTINGS > SKILLS WITH SKILLS OFF, IN REAL CHROME: Tab goes on round.
//
// Everything on the page's Settings tab after the switch is `inert` then, so
// the switch is the window's last stop. Only a real browser leaves inert
// controls out of Tab's way, so the fixture is the real Settings modal
// (`settings-modal-only`) on its real Skills page.

test.use({ viewport: { width: 1280, height: 800 } });

async function openSkillsTurnedOff(page: Page): Promise<void> {
  await page.goto(
    `${fixture("settings-modal-only")}?kind=settings&section=skills&theme=dark`,
  );
  await page.waitForFunction("window.__settingsModalOnly?.ready === true");
  await page.evaluate(`(async () => {
    const { getHostBindingSnapshot } = await import("/src/lib/host/runtime.ts");
    const { useAuthStore } = await import("/src/stores/auth/auth-store.ts");
    const { fakeEnvironmentCloud } = await import("/src/components/settings/host-scope/__tests__/host-access-test-support.ts");
    const { openSkillsPage } = await import("/src/components/settings/skill-store/open-skills-page.ts");
    const { auth } = getHostBindingSnapshot();
    const userId = "keyboard-viewer";
    const environment = { environmentId: "env-personal", name: "Personal", personal: true };
    const { cloud } = fakeEnvironmentCloud(() => ({ status: 404, body: {} }));
    auth.environmentCloud = () => cloud;
    auth.listEnvironments = async () => ({ kind: "ok", list: { environments: [
      { environmentId: environment.environmentId, ownerKind: "user", ownerId: userId, roomId: "room-personal", label: environment.name },
    ] } });
    const answers = {
      list: { skills: [], reviewer: true, newSkillsMode: "self_evolving", skillsOn: false },
      "repository/list": { repositories: [] },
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
    openSkillsPage({ kind: "environment", environment });
  })()`);
}

test("Tab goes round the Settings window past what is locked while skills are off", async ({
  page,
}) => {
  await openSkillsTurnedOff(page);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("tab", { name: "Settings", exact: true }).click();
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
});
