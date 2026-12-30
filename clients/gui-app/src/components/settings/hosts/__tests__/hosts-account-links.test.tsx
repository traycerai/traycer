import {
  mountShell,
  openProviderLink,
  findSettingsElement,
  preparePersonalHosts,
} from "./hosts-moved-computer-fixture";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import {
  WINDOW_HOST_ID,
  OTHER_HOST_ID,
  PERSONAL_ENV,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { cloudProviderKeyKeys } from "@/lib/query-keys/cloud-provider-key-keys";
import type { EnvironmentProfileRecords } from "@traycer-clients/shared/host-client/profile-record-actions";
import { useTabsStore } from "@/stores/tabs/store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { useSettingsVisit } from "@/stores/settings/settings-scope-store";

function TabVisit(props: { readonly children: ReactNode }): ReactNode {
  useSettingsVisit("tab");
  return props.children;
}

async function openVisit(): Promise<void> {
  const shell = mountShell(undefined);
  preparePersonalHosts();
  const records = cloudProviderKeyKeys.records(
    "user-me",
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
    providers: [],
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
  render(<TabVisit>{shell.tabTree()}</TabVisit>);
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
    await openVisit();
    openProviderLink(WINDOW_HOST_ID, {
      harnessId: "claude",
      profileId: "work",
      startSignIn: true,
    });
    await screen.findByRole("dialog", { name: "Sign in again" });
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal?.hostId,
    ).toBe(WINDOW_HOST_ID);
    expect(useSettingsHostScopeStore.getState().providerRequest).toBeNull();
    openProviderLink(null, { harnessId: "claude", tab: "env" });
    await screen.findByRole("tab", { name: "Env", selected: true });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
