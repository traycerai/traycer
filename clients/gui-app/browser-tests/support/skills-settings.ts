import type { Page } from "@playwright/test";

import { fixture, waitForFiniteAnimations } from "./fixtures.ts";

const VIEWER_ID = "skills-viewer";

/** The account's own environment, as its directory lists it. */
export const PERSONAL_ENVIRONMENT = {
  environmentId: "env-personal",
  ownerKind: "user",
  ownerId: VIEWER_ID,
  roomId: "room-personal",
  label: "Personal",
};

/** A team the account is in, as its directory lists it. */
export const TEAM_ENVIRONMENT = {
  environmentId: "env-acme",
  ownerKind: "organization",
  ownerId: "team-a",
  roomId: "room-a",
  label: "Acme",
  effectiveRole: "admin",
  kind: "team",
  hostCount: 1,
  providerHandle: "handle-a",
};

/** What the Skills page in the real Settings window is told. */
export interface SkillsSettingsWorld {
  /** Added to the fixture's address, such as `&phone=1&path=/settings/skills`; "" for the window. */
  readonly query: string;
  /** The account's environments, as its directory lists them. */
  readonly environments: readonly object[];
  /** The environment picked in Settings. */
  readonly pick: object;
  /** The store's answers by route; null for one that never comes, and a route left out can't be reached. */
  readonly answers: Readonly<Record<string, object | null>>;
}

/**
 * Opens Settings on its Skills page, signed in: the real modal, or the phone's
 * page (`settings-modal-only`), with the account's directory and the store
 * answering as `world` says.
 */
export async function openSkillsSettings(
  page: Page,
  world: SkillsSettingsWorld,
): Promise<void> {
  await page.goto(
    `${fixture("settings-modal-only")}?kind=settings&section=skills&theme=dark${world.query}`,
  );
  await page.waitForFunction("window.__settingsModalOnly?.ready === true");
  await page.evaluate(`(async () => {
    const { getHostBindingSnapshot } = await import("/src/lib/host/runtime.ts");
    const { useAuthStore } = await import("/src/stores/auth/auth-store.ts");
    const { fakeEnvironmentCloud } = await import("/src/components/settings/host-scope/__tests__/host-access-test-support.ts");
    const { useSettingsEnvironmentPickStore } = await import("/src/stores/settings/settings-environment-pick-store.ts");
    const { auth } = getHostBindingSnapshot();
    const { cloud } = fakeEnvironmentCloud(() => ({ status: 404, body: {} }));
    auth.environmentCloud = () => cloud;
    auth.listEnvironments = async () => ({ kind: "ok", list: { environments: ${JSON.stringify(world.environments)} } });
    const answers = ${JSON.stringify(world.answers)};
    auth.skillsRequest = async (route) =>
      answers[route] === null
        ? new Promise(() => {})
        : route in answers
        ? { kind: "answered", status: 200, text: JSON.stringify(answers[route]) }
        : { kind: "no_response" };
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: ${JSON.stringify(VIEWER_ID)}, username: "Viewer" },
    });
    useSettingsEnvironmentPickStore.getState().setPick(${JSON.stringify(world.pick)});
  })()`);
  await waitForFiniteAnimations(page);
}
