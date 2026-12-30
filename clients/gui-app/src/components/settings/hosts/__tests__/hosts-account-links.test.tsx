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
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import { BotServiceLines } from "@/components/chat/bot-service-lines";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import { botServiceEntry } from "@/stores/notifications/__tests__/bot-service-row-fixture";
import { seedRows } from "@/components/chat/__tests__/child-request-support";
import {
  BOT,
  EPIC_ID,
} from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import {
  teamPageSignedIn,
  TEAM_TEST_VIEWER,
  hostIdsOf,
  teamLoginStartedAnswer,
  type TeamAwaitLoginWireAnswer,
  type TeamPageHarness,
} from "../../environment/__tests__/team-configuration-test-support";
import {
  claudeLoginProviderRow,
  personalClaudeSignInHandlers,
  teamProviderProfile,
  profile,
} from "../../environment/__tests__/team-providers-test-support";

async function openVisit(
  providerState: "signed-out" | "managed",
): Promise<TeamPageHarness> {
  const shell = mountShell({
    providers: personalClaudeSignInHandlers([], {
      ...(providerState === "signed-out"
        ? {
            "providers.list": () => ({
              native: null,
              offersSignIns: true,
              providers: [
                {
                  ...claudeLoginProviderRow(),
                  cliBinaryResolved: true,
                  profiles: [],
                  localSignIn: {
                    status: "signed-out" as const,
                    needsSignIn: true,
                  },
                },
              ],
            }),
          }
        : {}),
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
    removedProfiles: [
      { providerId: "claude-code", profileId: "removed-profile", aliases: [] },
    ],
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
  useHostNotificationsStore.getState().reset();
  useTabsStore.setState({ systemTabs: { history: null, settings: null } });
});

describe("host account links open on their named computer", () => {
  it("opens OpenRouter's API key control for B and drops the account intent after switching to CLI", async () => {
    await openVisit("managed");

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
    const harness = await openVisit("managed");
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

  it("keeps Profiles open for a removed account until the person chooses Env", async () => {
    const harness = await openVisit("managed");
    openProviderLink(WINDOW_HOST_ID, {
      harnessId: "claude",
      profileId: "removed-profile",
      startSignIn: false,
    });

    await screen.findByText("ada@example.com");
    expect(
      screen.getByRole("tab", { name: /^Profiles/, selected: true }),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(screen.getByRole("tab", { name: "Env" }));
    await findSettingsElement("host-providers-tab");
    expect(screen.getByTestId("settings-scope-host").textContent).toContain(
      "window-box",
    );
    expect(harness.paramsOf("providers.startLogin")).toEqual([]);
  });

  it("opens Providers from a bot service sign-in line on its computer when Claude is signed out", async () => {
    const harness = await openVisit("signed-out");
    seedRows([
      botServiceEntry({
        epicId: EPIC_ID,
        chatId: BOT,
        updatedAt: 10,
        stop: {
          cause: "sign_in",
          account: "Claude",
          providerId: "claude-code",
        },
      }),
    ]);
    render(
      <harness.Wrapper>
        <RunnerHostProvider runnerHost={harness.runnerHost}>
          <TabHostProvider hostId={WINDOW_HOST_ID}>
            <ChatTileSessionContext
              value={{ epicId: EPIC_ID, address: BOT, hostId: WINDOW_HOST_ID }}
            >
              <BotServiceLines />
            </ChatTileSessionContext>
          </TabHostProvider>
        </RunnerHostProvider>
      </harness.Wrapper>,
    );
    await waitFor(() =>
      expect(hostIdsOf(harness, "providers.list")).toContain(WINDOW_HOST_ID),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Sign in again" }),
    );
    await waitFor(() =>
      expect(harness.paramsOf("providers.awaitLogin")).toHaveLength(1),
    );
    expect(harness.paramsOf("providers.startLogin")).toMatchObject([
      { providerId: "claude-code", profileId: null, target: null },
    ]);
    expect(hostIdsOf(harness, "providers.startLogin")).toEqual([
      WINDOW_HOST_ID,
    ]);
  });
});
