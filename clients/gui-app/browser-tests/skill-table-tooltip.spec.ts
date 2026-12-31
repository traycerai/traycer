import { expect, test } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";

// SETTINGS > SKILLS IN THE SETTINGS WINDOW: a hover label over a modal dialog
// catches no press. Radix writes `pointer-events: auto` on the label itself
// there, so only real layout under a real dialog shows what a press would hit.

test.use({ viewport: { width: 1200, height: 800 } });

test("a sorted column's hover label in the Settings window lets a press through to what is under it", async ({
  page,
}) => {
  await page.goto(
    `${fixture("settings-modal-only")}?kind=settings&section=skills&theme=dark`,
  );
  await page.waitForFunction("window.__settingsModalOnly?.ready === true");
  // A person signed in, their own environment, and a skill store with nothing in it.
  await page.evaluate(`(async () => {
    const { getHostBindingSnapshot } = await import("/src/lib/host/runtime.ts");
    const { useAuthStore } = await import("/src/stores/auth/auth-store.ts");
    const { fakeEnvironmentCloud } = await import("/src/components/settings/host-scope/__tests__/host-access-test-support.ts");
    const { openSkillsNeedsApproval } = await import("/src/components/settings/skill-store/open-skills-page.ts");
    const { auth } = getHostBindingSnapshot();
    const userId = "label-viewer";
    const environment = { environmentId: "env-personal", name: "Personal", personal: true };
    const { cloud } = fakeEnvironmentCloud(({ method, url }) => {
      if (method !== "GET") return { status: 405, body: {} };
      const path = new URL(url).pathname;
      if (path.endsWith("/hosts") || path.endsWith("/host-overrides/summary"))
        return { status: 200, body: { hosts: [] } };
      if (path.endsWith("/members"))
        return { status: 200, body: { viewer: { effectiveRole: "admin" } } };
      if (path.endsWith("/revision")) return { status: 200, body: { revision: "0" } };
      return { status: 404, body: {} };
    });
    auth.environmentCloud = () => cloud;
    auth.listEnvironments = async () => ({ kind: "ok", list: { environments: [{
      environmentId: environment.environmentId,
      ownerKind: "user",
      ownerId: userId,
      roomId: "room-personal",
      label: environment.name,
    }] } });
    auth.skillsRequest = async (route) => {
      if (route !== "list" && route !== "deleted" && route !== "activity")
        return { kind: "no_response" };
      const body = route === "activity"
        ? { skills: [], readAt: 1, seenUpTo: null }
        : { skills: [], reviewer: true, newSkillsMode: "self_evolving" };
      return { kind: "answered", status: 200, text: JSON.stringify(body) };
    };
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId, username: "Label" },
    });
    openSkillsNeedsApproval(environment);
  })()`);
  const dialog = page.locator('[data-slot="dialog-content"]');
  await dialog.getByRole("tab", { name: "Shared" }).click();

  // Only a sorted column says its order, and the press that sorts closes it.
  const head = dialog.getByRole("button", { name: "Skill", exact: true });
  await head.click();
  await page.mouse.move(0, 0);
  await head.hover();
  const label = page.locator('[data-slot="tooltip-content"]');
  await expect(label).toContainText("A → Z");
  // The label grows into place.
  await label.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  );

  const box = await boxOf(label);
  const hitsLabel = await page.evaluate(
    ([x, y]) =>
      document
        .elementFromPoint(x, y)
        ?.closest('[data-slot="tooltip-content"]') !== null,
    [box.x + box.width / 2, box.y + box.height / 2],
  );
  expect(hitsLabel).toBe(false);
});
