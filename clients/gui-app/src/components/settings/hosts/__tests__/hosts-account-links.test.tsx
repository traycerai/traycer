import {
  mountShell,
  PersistentVisit,
  openProviderLink,
  findSettingsElement,
  preparePersonalHosts,
} from "./hosts-moved-computer-fixture";
import {
  act,
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  WINDOW_HOST_ID,
  OTHER_HOST_ID,
  PERSONAL_ENV,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";
import { cloudProviderKeyKeys } from "@/lib/query-keys/cloud-provider-key-keys";
import type { EnvironmentProfileRecords } from "@traycer-clients/shared/host-client/profile-record-actions";
import { useTabsStore } from "@/stores/tabs/store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import {
  teamPageSignedIn,
  TEAM_TEST_VIEWER,
  hostIdsOf,
  teamLoginStartedAnswer,
  type TeamAwaitLoginWireAnswer,
  type TeamPageHarness,
} from "../../environment/__tests__/team-configuration-test-support";
import {
  personalClaudeSignInHandlers,
  teamProviderProfile,
  profile,
} from "../../environment/__tests__/team-providers-test-support";

async function openVisit(): Promise<TeamPageHarness> {
  const shell = mountShell({
    providers: personalClaudeSignInHandlers([], {
      "providers.startLogin": () => teamLoginStartedAnswer(),
      "providers.awaitLogin": () =>
        new Promise<TeamAwaitLoginWireAnswer>(() => {}),
    }),
  });
  await teamPageSignedIn();
  preparePersonalHosts();
  shell.harness.cloudResponses.set(
    `GET /api/v3/environments/${PERSONAL_ENV}/items`,
    () => jsonEnvironmentAnswer({ items: [profile(true, 4)] }),
  );
  const records = cloudProviderKeyKeys.records(
    TEAM_TEST_VIEWER,
    shell.harness.auth.getIdentityGeneration(),
    PERSONAL_ENV,
  );
  shell.harness.queryClient.setQueryDefaults(records, {
    staleTime: Infinity,
    gcTime: Infinity,
  });
  shell.harness.queryClient.setQueryData<EnvironmentProfileRecords>(records, {
    profileSyncEnabled: true,
    environmentRevision: null,
    providers: [
      {
        providerId: "claude-code",
        profiles: [
          teamProviderProfile({
            profileId: "prof-1",
            label: "Work",
            authStatus: "authenticated",
            personNotice: null,
            apiKeyConfigured: false,
          }),
        ],
      },
    ],
    removedProfiles: [],
    providerKeys: [],
    accountAliases: [],
  });
  useTabsStore.getState().openSystemTab({
    kind: "settings",
    name: "Settings",
    lastPath: "/settings/providers",
  });
  useTabsStore.setState({
    systemTabs: {
      history: null,
      settings: {
        id: "settings",
        kind: "settings",
        name: "Settings",
        lastPath: "/settings/providers",
        openedAsTab: true,
      },
    },
  });
  render(<PersistentVisit surface="tab">{shell.tabTree()}</PersistentVisit>);
  await screen.findByRole("navigation", { name: "Providers" });
  act(() =>
    useSettingsHostScopeStore
      .getState()
      .editHost("personal", { hostId: OTHER_HOST_ID, name: "D name" }),
  );
  await findSettingsElement("host-providers-tab");
  expect(screen.getByTestId("settings-scope-host").textContent).toContain(
    "D name",
  );
  return shell.harness;
}

afterEach(() => {
  cleanup();
  useTabsStore.setState({ systemTabs: { history: null, settings: null } });
});

describe("host account links open on their named computer", () => {
  it("opens OpenRouter's API key control for B and drops the account intent after switching to CLI", async () => {
    await openVisit();

    openProviderLink(WINDOW_HOST_ID, {
      harnessId: "openrouter",
      tab: "account",
    });

    await screen.findByRole("tab", { name: "Account", selected: true });
    expect(
      screen.getByRole("button", { name: /^OpenRouter/, current: true }),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal?.hostId,
    ).toBe(WINDOW_HOST_ID);
    expect(await screen.findByLabelText(/API key/i)).toBeTruthy();

    openProviderLink(WINDOW_HOST_ID, { harnessId: "codex", tab: "general" });

    await screen.findByRole("tab", { name: "CLI & Args", selected: true });
    expect(screen.getByTestId("settings-scope-host").textContent).toContain(
      "window-box",
    );
    expect(screen.queryByLabelText(/API key/i)).toBeNull();
  });
  it("delivers the sign-in on B once and leaves no sign-in for a later selection", async () => {
    const harness = await openVisit();
    openProviderLink(WINDOW_HOST_ID, {
      harnessId: "claude",
      profileId: "prof-1",
      startSignIn: true,
    });
    const dialog = await screen.findByRole("dialog", {
      name: "Sign in to Work",
    });
    await waitFor(() =>
      expect(harness.paramsOf("providers.startLogin")).toMatchObject([
        { providerId: "claude-code", profileId: "prof-1", target: null },
      ]),
    );
    expect(hostIdsOf(harness, "providers.startLogin")).toEqual([
      WINDOW_HOST_ID,
    ]);
    fireEvent.click(
      await within(dialog).findByRole("button", { name: "Cancel sign-in" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(screen.getByRole("tab", { name: "Env" }));
    await findSettingsElement("host-providers-tab");
    expect(screen.getByTestId("settings-scope-host").textContent).toContain(
      "window-box",
    );
    openProviderLink(WINDOW_HOST_ID, { harnessId: "claude", tab: "usage" });
    await screen.findByRole("tab", {
      name: /^Profiles/,
      selected: true,
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);
  });
});
