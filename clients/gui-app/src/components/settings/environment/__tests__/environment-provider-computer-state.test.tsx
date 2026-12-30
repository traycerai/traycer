import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import "./team-provider-profiles-test-support";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AMBIENT_PROFILE_ID_SENTINEL } from "@traycer/protocol/host/agent/shared";
import { ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION } from "@traycer/protocol/host";
import type {
  ProviderCliState,
  ProviderManagedVersions,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  admitCurrentUserToTeamWindow,
  configurationItem,
  hostIdsOf,
  mountTeamPageThroughBoundary,
  mountVerifiedTeamProvidersPage,
  personalPoolSource,
  registerBorrowableRemoteSession,
  setTeamPageHostDirectoryAvailability,
  teamAwaitLoginSignInRequestAnswer,
  teamLoginStartedAnswer,
  teamProfileRecord,
  teamProfileRecordHttpBoundary,
  teamProfileRecordsBody,
  type TeamBoundaryPageHarness,
  type TeamPageRole,
} from "./team-configuration-test-support";
import {
  negotiateMethods,
  negotiateMethodsOn,
  providerState,
  reachableHost,
} from "./mcp-skills-test-support";
import {
  claudeLoginProviderRow,
  handlers,
  pack,
  profile,
  railPieces,
  teamProfile,
  teamProviderProfile,
} from "./team-providers-test-support";

const PACK_METHODS = {
  "providers.installPackVersion": { major: 1, minor: 0 },
  "providers.removePackVersion": { major: 1, minor: 0 },
  "providers.usePackVersion": { major: 1, minor: 0 },
  "providers.setPackPolicy": { major: 1, minor: 0 },
} as const;
const AUTO_MODE_CATALOG = {
  "agent.gui.listHarnesses": { major: 10, minor: 0 },
} as const;

const LOGIN_METHODS = {
  "providers.startLogin": { major: 1, minor: 5 },
  "providers.awaitLogin": { major: 2, minor: 5 },
} as const;

const LOCAL_SIGN_IN_HOST = {
  ...reachableHost,
  hostId: mockLocalHostEntry.hostId,
};

function providerEnabledItem(
  harnessId: string,
  enabled: boolean,
  revision: number,
): ConfigurationItem {
  return configurationItem({
    kind: "provider_enabled",
    key: harnessId,
    value: { enabled },
    revision,
  });
}

function managedVersions(): ProviderManagedVersions {
  return {
    autoDownload: true,
    pinnedVersion: null,
    updateAvailable: null,
    sharedWithProviders: [],
    totalSizeBytes: null,
    available: [],
  };
}

function claudeWithPack(enabled: boolean): ProviderCliState {
  return {
    ...claudeLoginProviderRow(),
    enabled,
    packId: "claude",
    managedVersions: managedVersions(),
  };
}

beforeEach(() => {
  teamProfileRecordHttpBoundary.list = {
    status: 200,
    body: teamProfileRecordsBody([]),
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function admit(): Promise<void> {
  await waitFor(() => {
    expect(useAuthStore.getState().contextMetadata?.userId).toBe(
      "team-test-user",
    );
  });
  admitCurrentUserToTeamWindow();
}

async function mountEnvironmentWith(
  providers: readonly ProviderCliState[],
  role: TeamPageRole,
  options: {
    readonly extraHandlers?: Readonly<
      Record<string, (params: unknown) => unknown>
    >;
    readonly listVersion?: { readonly major: number; readonly minor: number };
    readonly extraItems?: readonly ConfigurationItem[];
  },
): Promise<TeamBoundaryPageHarness> {
  const extraHandlers = options.extraHandlers ?? {};
  const listVersion = options.listVersion ?? { major: 10, minor: 20 };
  const extraItems = options.extraItems ?? [];
  const harness = mountTeamPageThroughBoundary(
    role,
    {
      ...handlers(() => [pack("1.2.0", 3), ...extraItems]),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
      "providers.list": () => ({
        providers: [...providers],
        native: null,
        offersSignIns: true,
      }),
      ...extraHandlers,
    },
    "providers",
  );
  const methods = {
    "providers.list": listVersion,
    "providers.nativeMutate":
      ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION.version,
    ...PACK_METHODS,
    ...AUTO_MODE_CATALOG,
    "host.getRateLimitUsage": { major: 6, minor: 1 },
  };
  negotiateMethods(methods);
  negotiateMethodsOn(reachableHost.hostId, methods);
  // host-a is a remote directory row. It is readable without a new dial only
  // when a borrowable session is already open, which is what shows Refresh
  // and the version menu.
  registerBorrowableRemoteSession(reachableHost.hostId);
  await admit();
  render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
  return harness;
}

async function mountEnvironment(
  providers: readonly ProviderCliState[],
  role: TeamPageRole,
  extraItems: readonly ConfigurationItem[],
): Promise<TeamBoundaryPageHarness> {
  return mountEnvironmentWith(providers, role, { extraItems });
}

function activePane(): HTMLElement {
  const pane = document.querySelector<HTMLElement>(
    '[role="tabpanel"][data-state="active"]',
  );
  if (pane === null) throw new Error("no section is open");
  return pane;
}

async function openTab(name: string): Promise<HTMLElement> {
  await userEvent.click(await screen.findByRole("tab", { name }));
  return activePane();
}

describe("an environment's Providers page follows cloud items and the viewed computer's version menu", () => {
  it("shows one Managed row, the version menu, header Refresh, and no pack-policy input", async () => {
    const harness = await mountEnvironment(
      [claudeWithPack(true)],
      "editor",
      [],
    );

    expect(
      await screen.findByRole("button", { name: "Refresh all providers" }),
    ).toBeTruthy();
    await userEvent.click(
      screen.getByRole("button", { name: "Refresh all providers" }),
    );
    await waitFor(() => {
      const listCalls = harness.paramsOf("providers.list");
      const matchesRefresh = (params: unknown, forced: boolean): boolean =>
        typeof params === "object" &&
        params !== null &&
        "expectedEnvironmentId" in params &&
        params.expectedEnvironmentId === "env-a" &&
        ("forceAuthRefresh" in params && params.forceAuthRefresh === true) ===
          forced;
      const forcedIndex = listCalls.findIndex((params) =>
        matchesRefresh(params, true),
      );
      expect(forcedIndex).toBeGreaterThanOrEqual(0);
      expect(
        listCalls
          .slice(forcedIndex + 1)
          .some((params) => matchesRefresh(params, false)),
      ).toBe(true);
    });

    await openTab("CLI & Args");

    const managed = await screen.findByTestId("environment-cli-version-row");
    expect(within(managed).getByText("Managed by Traycer.")).toBeTruthy();
    expect(within(managed).getByText("1.2.0")).toBeTruthy();
    expect(screen.queryByLabelText("claude pinned version")).toBeNull();
    expect(
      await screen.findByRole("button", { name: "claude CLI version" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("switch", { name: "Download updates automatically" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Add custom path/i }),
    ).toBeNull();
  });

  describe("when provider_enabled is off in the environment", () => {
    const INERT_CLAUDE_TABS = ["CLI & Args", "Env", "Permissions"];

    it("reads off on the rail and dims every tab except Profiles & Limits", async () => {
      await mountEnvironment([claudeWithPack(true)], "editor", [
        providerEnabledItem("claude", false, 1),
      ]);

      await screen.findByRole("tab", { name: "CLI & Args" });
      await waitFor(() => {
        expect(railPieces("Claude Code").subtitle).toBe("off");
      });
      for (const name of INERT_CLAUDE_TABS) {
        const pane = await openTab(name);
        expect(pane.hasAttribute("inert"), name).toBe(true);
        expect(
          screen.getByText(
            "Claude Code is off. Turn it on to change its settings.",
          ),
          name,
        ).toBeTruthy();
      }
      const usagePane = await openTab("Profiles & Limits");
      expect(usagePane.hasAttribute("inert")).toBe(false);
    });

    it("keeps Account inert when Cursor is off in the environment", async () => {
      await mountEnvironment([claudeWithPack(true)], "editor", [
        providerEnabledItem("cursor", false, 1),
      ]);

      await userEvent.click(
        await screen.findByRole("button", { name: /^Cursor/ }),
      );
      const pane = await openTab("Account");

      expect(pane.hasAttribute("inert")).toBe(true);
    });

    it("leaves nothing inert while the provider is enabled and omits Plugins/Skills/MCP tabs", async () => {
      await mountEnvironment([claudeWithPack(true)], "editor", []);

      await screen.findByRole("tab", { name: "CLI & Args" });
      for (const name of ["Profiles & Limits", ...INERT_CLAUDE_TABS]) {
        const pane = await openTab(name);
        expect(pane.hasAttribute("inert"), name).toBe(false);
      }
      expect(screen.queryByRole("tab", { name: "Plugins" })).toBeNull();
      expect(screen.queryByRole("tab", { name: "Skills" })).toBeNull();
      expect(screen.queryByRole("tab", { name: "MCP" })).toBeNull();
      expect(screen.queryByText(/is off\. Turn it on/)).toBeNull();
      expect(railPieces("Claude Code").subtitle).not.toBe("off");
    });

    it("omits 'Turn it on' and names the team in the off hint for a viewer", async () => {
      await mountEnvironment([claudeWithPack(true)], "viewer", [
        providerEnabledItem("claude", false, 1),
      ]);

      await openTab("Permissions");
      expect(screen.getByText("Claude Code is off in Acme.")).toBeTruthy();
      expect(screen.queryByText(/Turn it on/)).toBeNull();

      await openTab("CLI & Args");
      expect(screen.getByText("Claude Code is off in Acme.")).toBeTruthy();
      expect(screen.queryByText(/Turn it on/)).toBeNull();
    });
  });

  describe("viewer inspection and retired host tabs on cloud Providers pages", () => {
    it("lets a team viewer inspect static CLI policy and Permissions read-only without write controls or host tabs", async () => {
      await mountEnvironmentWith([claudeWithPack(true)], "viewer", {});

      const cliPane = await openTab("CLI & Args");
      expect(cliPane.hasAttribute("inert")).toBe(false);
      const managed = await screen.findByTestId("environment-cli-version-row");
      expect(within(managed).getByText("Managed by Traycer.")).toBeTruthy();
      expect(within(managed).getByText("1.2.0")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: /Add custom path/i }),
      ).toBeNull();
      expect(
        await screen.findByRole("button", { name: "claude CLI version" }),
      ).toBeTruthy();
      const updates = screen.getByRole("switch", {
        name: "Download updates automatically",
      });
      expect(updates.hasAttribute("disabled")).toBe(true);
      expect(updates.getAttribute("aria-checked")).toBe("true");
      expect(screen.queryByLabelText("claude pinned version")).toBeNull();
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();

      const permissionsPane = await openTab("Permissions");
      expect(permissionsPane.hasAttribute("inert")).toBe(false);
      expect(
        screen.getByText(
          "Uses Traycer's judge and your rules from Permissions.",
        ),
      ).toBeTruthy();
      expect(screen.queryByRole("tab", { name: "Plugins" })).toBeNull();
      expect(screen.queryByRole("tab", { name: "Skills" })).toBeNull();
      expect(screen.queryByRole("tab", { name: "MCP" })).toBeNull();
    });

    it("opens the target tab for a tab-only deep link to the already selected provider", async () => {
      await mountEnvironment([claudeWithPack(true)], "editor", []);

      await userEvent.click(
        await screen.findByRole("button", { name: /^Claude Code/ }),
      );
      await openTab("Env");
      expect(
        screen.getByRole("tab", { name: "Env" }).getAttribute("data-state"),
      ).toBe("active");

      act(() => {
        useSettingsScopeStore.getState().open("providers");
        useSettingsHostScopeStore.setState({
          providerRequest: {
            hostId: null,
            harnessId: "claude",
            tab: "general",
            startSignIn: false,
          },
        });
      });

      await waitFor(() => {
        expect(
          screen
            .getByRole("tab", { name: "CLI & Args" })
            .getAttribute("data-state"),
        ).toBe("active");
      });
    });

    it("keeps Antigravity's Plugins and Skills tabs off the cloud environment page", async () => {
      const provider = providerState("antigravity", ["global"]);
      const harness = await mountEnvironmentWith(
        [
          {
            ...provider,
            nativeCapabilities: {
              ...provider.nativeCapabilities,
              supportedTabs: ["plugins", "skills", "mcp"],
              plugins: {
                addModes: [],
                marketplaceBrowse: false,
                actionScopes: {
                  list: ["global"],
                  add: [],
                  remove: [],
                  setEnabled: [],
                },
                traycerSessionToolsNotice: false,
              },
              skills: {
                actionScopes: {
                  list: ["global"],
                  add: [],
                  create: [],
                  import: [],
                  remove: [],
                },
              },
            },
          },
        ],
        "editor",
        {},
      );
      await waitFor(() => {
        const report = harness.queryClient
          .getQueryCache()
          .findAll({
            predicate: (query) => query.meta?.providerInventory !== undefined,
          })
          .at(0);
        expect(report?.state.data).toMatchObject({
          providers: [
            {
              providerId: "antigravity",
              nativeCapabilities: {
                supportedTabs: ["plugins", "skills", "mcp"],
              },
            },
          ],
        });
      });

      await userEvent.click(
        await screen.findByRole("button", { name: /^Antigravity/ }),
      );
      await screen.findByRole("tab", { name: "Profiles" });
      expect(screen.queryByRole("tab", { name: "Plugins" })).toBeNull();
      expect(screen.queryByRole("tab", { name: "Skills" })).toBeNull();
      expect(screen.queryByRole("tab", { name: "MCP" })).toBeNull();
    });
  });
});

/** A computer with no local sign-in yet. */
function signedOutLocally(): ProvidersListResponse["providers"][number] {
  const row = claudeLoginProviderRow();
  return {
    ...row,
    loginCapability: {
      oauthArgs: [],
      token: null,
      codePaste: null,
      terminalLogin: null,
      remoteSafe: {},
      selfOpensBrowser: null,
    },
    localSignIn: { status: "signed-out", needsSignIn: true },
  };
}

async function mountSignIn(
  role: TeamPageRole,
): Promise<TeamBoundaryPageHarness> {
  const harness = mountTeamPageThroughBoundary(
    role,
    {
      ...handlers(() => []),
      "environment.host.list": () => ({ hosts: [LOCAL_SIGN_IN_HOST] }),
      "providers.list": () => ({
        providers: [signedOutLocally()],
        native: null,
        offersSignIns: true,
      }),
      "providers.startLogin": () => teamLoginStartedAnswer(),
      "providers.awaitLogin": () => teamAwaitLoginSignInRequestAnswer(),
    },
    "providers",
  );
  const methods = {
    "providers.list": { major: 10, minor: 20 },
    ...LOGIN_METHODS,
  };
  negotiateMethods(methods);
  negotiateMethodsOn(LOCAL_SIGN_IN_HOST.hostId, methods);
  await admit();
  render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
  return harness;
}

function personalPool(): Extract<ConfigurationSource, { kind: "pool" }> {
  const source = personalPoolSource();
  if (source.kind !== "pool") throw new Error("expected a pool source");
  return source;
}

async function mountReadOnlyPersonal(
  effectiveRole: "owner" | "viewer",
): Promise<void> {
  const harness = mountVerifiedTeamProvidersPage(
    { ...personalPool(), effectiveRole, transportReadOnly: true },
    {
      ...handlers(() => []),
      "environment.host.list": () => ({ hosts: [LOCAL_SIGN_IN_HOST] }),
      "providers.list": () => ({
        providers: [signedOutLocally()],
        native: null,
        offersSignIns: true,
      }),
      "providers.startLogin": () => teamLoginStartedAnswer(),
      "providers.awaitLogin": () => teamAwaitLoginSignInRequestAnswer(),
    },
    { "providers.list": { major: 10, minor: 20 }, ...LOGIN_METHODS },
  );
  negotiateMethodsOn(LOCAL_SIGN_IN_HOST.hostId, {
    "providers.list": { major: 10, minor: 20 },
    ...LOGIN_METHODS,
  });
  await admit();
  render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
}

/** Asks for the computer's own sign-in, as a chat's Sign in does. */
function requestLocalSignIn(): void {
  act(() => {
    useSettingsScopeStore.getState().open("providers");
    useSettingsHostScopeStore.setState({
      providerRequest: {
        harnessId: "claude",
        hostId: LOCAL_SIGN_IN_HOST.hostId,
        profileId: AMBIENT_PROFILE_ID_SENTINEL,
        startSignIn: true,
      },
    });
  });
}

describe("a local sign-in on an environment's Providers page", () => {
  it("drops a request whose permission is lost, and starts none when it returns", async () => {
    const harness = await mountSignIn("editor");

    await screen.findByText("not signed in");
    requestLocalSignIn();
    await screen.findByRole("dialog", { name: "Sign in on Mac mini" });
    await waitFor(() => {
      expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);
    });

    harness.environmentListState.currentRole = "viewer";
    await harness.rereadEnvironmentList();
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Sign in on Mac mini" }),
      ).toBeNull();
    });

    harness.environmentListState.currentRole = "editor";
    await harness.rereadEnvironmentList();
    await waitFor(() => {
      expect(
        screen
          .getByRole("switch", { name: "Claude Code enabled" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    expect(
      screen.queryByRole("dialog", { name: "Sign in on Mac mini" }),
    ).toBeNull();
    expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);

    requestLocalSignIn();
    await screen.findByRole("dialog", { name: "Sign in on Mac mini" });
    await waitFor(() => {
      expect(harness.paramsOf("providers.startLogin")).toHaveLength(2);
    });
  });

  it("offers a signed-out OpenCode no sign-in and no empty limits card", async () => {
    const harness = mountTeamPageThroughBoundary(
      "editor",
      {
        ...handlers(() => [providerEnabledItem("opencode", true, 1)]),
        "environment.host.list": () => ({ hosts: [LOCAL_SIGN_IN_HOST] }),
        "providers.list": () => ({
          providers: [{ ...signedOutLocally(), providerId: "opencode" }],
          native: null,
          offersSignIns: true,
        }),
      },
      "providers",
    );
    const methods = {
      "providers.list": { major: 10, minor: 20 },
      ...LOGIN_METHODS,
    };
    negotiateMethods(methods);
    negotiateMethodsOn(LOCAL_SIGN_IN_HOST.hostId, methods);
    await admit();
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await userEvent.click(
      await screen.findByRole("button", { name: /^OpenCode/ }),
    );

    expect(await screen.findByText("not signed in")).toBeTruthy();
    expect(screen.queryByText("Local sign-ins")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Sign in on Mac mini" }),
    ).toBeNull();
    expect(screen.queryByText("No rate limits reported.")).toBeNull();
  });

  it("keeps a non-default provider disabled in environment settings when only a computer local sign-in exists", async () => {
    const harness = mountTeamPageThroughBoundary(
      "editor",
      {
        ...handlers(() => []),
        "environment.host.list": () => ({ hosts: [LOCAL_SIGN_IN_HOST] }),
        "providers.list": () => ({
          providers: [
            {
              ...claudeLoginProviderRow(),
              providerId: "opencode",
              localSignIn: { status: "signed-in", needsSignIn: false },
            },
          ],
          native: null,
          offersSignIns: true,
        }),
        "environment.configuration.items.put": () => ({
          outcome: "saved" as const,
          revision: 1,
        }),
      },
      "providers",
    );
    const methods = { "providers.list": { major: 10, minor: 20 } };
    negotiateMethods(methods);
    negotiateMethodsOn(LOCAL_SIGN_IN_HOST.hostId, methods);
    await admit();
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    await waitFor(() => {
      expect(hostIdsOf(harness, "providers.list")).toEqual([
        LOCAL_SIGN_IN_HOST.hostId,
      ]);
    });

    const openCodeRow = await screen.findByRole("button", {
      name: /^OpenCode/,
    });
    expect(openCodeRow.getAttribute("data-settings-provider-enabled")).toBe(
      "false",
    );
    expect(railPieces("OpenCode").subtitle).toBe("off");

    await userEvent.click(openCodeRow);
    const toggle = await screen.findByRole("switch", {
      name: "OpenCode enabled",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");

    await userEvent.click(toggle);
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toContainEqual(
        expect.objectContaining({
          kind: "provider_enabled",
          key: "opencode",
          value: { enabled: true },
        }),
      );
    });
  });

  it("is offered to Personal on a computer that serves the window read-only", async () => {
    await mountReadOnlyPersonal("owner");

    await screen.findByText("not signed in");
    requestLocalSignIn();

    expect(
      await screen.findByRole("dialog", { name: "Sign in on Mac mini" }),
    ).toBeTruthy();
  });

  it("is not offered to a viewer on the same read-only computer", async () => {
    await mountReadOnlyPersonal("viewer");

    await screen.findByText("not signed in");
    requestLocalSignIn();

    // The request is consumed, and opens nothing.
    await waitFor(() => {
      expect(useSettingsHostScopeStore.getState().providerRequest).toBeNull();
    });
    expect(
      screen.queryByRole("dialog", { name: "Sign in on Mac mini" }),
    ).toBeNull();
  });

  it("blames the team computer rather than view-only access when Personal is served read-only", async () => {
    const harness = mountVerifiedTeamProvidersPage(
      { ...personalPool(), effectiveRole: "owner", transportReadOnly: true },
      {
        ...handlers(() => [profile(true, 1)]),
        "environment.host.list": () => ({ hosts: [reachableHost] }),
        "providers.list": () => ({
          providers: [claudeWithPack(true)],
          native: null,
          offersSignIns: true,
        }),
      },
      { "providers.list": { major: 10, minor: 20 } },
    );
    negotiateMethodsOn(reachableHost.hostId, {
      "providers.list": { major: 10, minor: 20 },
    });
    await admit();
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    const toggle = await screen.findByRole("switch", {
      name: "Allow agents to use Work",
    });
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    await userEvent.hover(toggle);
    expect(
      await screen.findByRole("tooltip", {
        name: /Switch to a Personal computer to change this\./,
      }),
    ).toBeTruthy();
    expect(screen.queryByText(/You have view-only access\./)).toBeNull();
  });
});

describe("which computers an environment's Providers page reads", () => {
  it.each(["personal", "sandbox"] as const)(
    "reads an online %s computer this window has no open connection to, and keeps its report once it is offline",
    async (kind) => {
      const harness = mountTeamPageThroughBoundary(
        "editor",
        {
          ...handlers(() => []),
          "environment.host.list": () => ({
            hosts: [{ ...reachableHost, kind }],
          }),
          "providers.list": () => ({
            providers: [
              {
                ...claudeLoginProviderRow(),
                localSignIn: { status: "signed-in", needsSignIn: false },
              },
            ],
            native: null,
            offersSignIns: true,
          }),
        },
        "providers",
      );
      const methods = { "providers.list": { major: 10, minor: 20 } };
      negotiateMethods(methods);
      negotiateMethodsOn(reachableHost.hostId, methods);
      await admit();
      render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

      await screen.findByText("local sign-in");
      expect(hostIdsOf(harness, "providers.list")).toEqual([
        reachableHost.hostId,
      ]);

      setTeamPageHostDirectoryAvailability(reachableHost.hostId, false);
      await act(() => harness.queryClient.invalidateQueries());

      expect(screen.getByText("local sign-in")).toBeTruthy();
      expect(hostIdsOf(harness, "providers.list")).toHaveLength(1);
    },
  );
});

describe("Profiles & Limits scopes config and rate limits to the selected profile", () => {
  function claudeRateLimitAnswer(usedPercent: number) {
    return {
      totalTokens: 0,
      remainingTokens: 0,
      providerRateLimits: {
        provider: "claude-code" as const,
        available: true as const,
        subscriptionType: "max",
        fiveHour: null,
        sevenDay: {
          usedPercent,
          resetsAt: null,
          durationMinutes: 10_080,
        },
        sevenDayOpus: null,
        sevenDaySonnet: null,
        modelScoped: [],
        extraUsage: null,
      },
    };
  }

  it("shows only the selected Personal profile's plan and rate limits and switches them when picking another profile", async () => {
    const personal3 = {
      ...teamProviderProfile({
        profileId: "prof-3",
        label: "Personal 3",
        authStatus: "authenticated",
        personNotice: null,
        apiKeyConfigured: false,
      }),
      identity: {
        email: "three@example.com",
        tier: "Max",
        accountUuid: null,
      },
    };
    const personal1 = {
      ...teamProviderProfile({
        profileId: "prof-1",
        label: "Personal 1",
        authStatus: "authenticated",
        personNotice: null,
        apiKeyConfigured: false,
      }),
      identity: {
        email: "one@example.com",
        tier: "Pro",
        accountUuid: null,
      },
    };
    const harness = mountVerifiedTeamProvidersPage(
      personalPool(),
      {
        ...handlers(() => [
          teamProfile({
            key: "claude:prof-3",
            name: "Personal 3",
            revision: 1,
            enabled: true,
            accountIdentity: null,
          }),
          teamProfile({
            key: "claude:prof-1",
            name: "Personal 1",
            revision: 2,
            enabled: true,
            accountIdentity: null,
          }),
        ]),
        "environment.host.list": () => ({
          hosts: [{ ...reachableHost, hostLabel: "Pro" }],
        }),
        "providers.list": () => ({
          providers: [
            {
              ...claudeWithPack(true),
              profiles: [personal3, personal1],
              nextRunBinary: {
                kind: "path" as const,
                path: "/opt/traycer/claude",
                version: "2.1.332",
              },
            },
          ],
          native: null,
          offersSignIns: true,
        }),
        "host.getRateLimitUsage": (params: {
          readonly profileId?: string | null;
        }) => claudeRateLimitAnswer(params.profileId === "prof-1" ? 23 : 79),
      },
      {
        "providers.list": { major: 10, minor: 20 },
        "host.getRateLimitUsage": { major: 6, minor: 1 },
      },
    );
    negotiateMethodsOn(reachableHost.hostId, {
      "providers.list": { major: 10, minor: 20 },
      "host.getRateLimitUsage": { major: 6, minor: 1 },
    });
    registerBorrowableRemoteSession(reachableHost.hostId);
    await admit();
    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });

    const panel = await screen.findByRole("tabpanel");
    expect(await within(panel).findByText("Max")).toBeTruthy();
    expect(await within(panel).findByText(/79% used/)).toBeTruthy();
    expect(within(panel).queryByText(/23% used/)).toBeNull();
    expect(within(panel).queryByText("Pro")).toBeNull();
    expect(within(panel).queryByText(/Pro uses:/)).toBeNull();
    expect(within(panel).getAllByText("Rate limits")).toHaveLength(1);

    await userEvent.click(
      within(panel).getByRole("button", {
        name: "Reveal email for Personal 3",
      }),
    );
    expect(within(panel).getByText("three@example.com")).toBeTruthy();

    await userEvent.click(
      within(panel).getByRole("button", {
        name: "Claude Code profile: Personal 3",
      }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: /Personal 1/ }),
    );

    expect(await within(panel).findByText("Pro")).toBeTruthy();
    expect(await within(panel).findByText(/23% used/)).toBeTruthy();
    expect(within(panel).queryByText(/79% used/)).toBeNull();
    expect(within(panel).queryByText("Max")).toBeNull();
    expect(within(panel).queryByText("one@example.com")).toBeNull();
    expect(
      within(panel).getByRole("button", {
        name: "Reveal email for Personal 1",
      }),
    ).toBeTruthy();
    expect(within(panel).getAllByText("Rate limits")).toHaveLength(1);
  });

  it("lets a team viewer switch profiles to inspect each profile's rate limits read-only", async () => {
    teamProfileRecordHttpBoundary.list = {
      status: 200,
      body: teamProfileRecordsBody([
        teamProfileRecord({
          profileId: "team-a",
          harnessId: "claude",
          name: "Team Alpha",
          readerLabel: "live",
          kind: "oauth_code",
        }),
        teamProfileRecord({
          profileId: "team-b",
          harnessId: "claude",
          name: "Team Beta",
          readerLabel: "live",
          kind: "oauth_code",
        }),
      ]),
    };
    await mountEnvironmentWith(
      [
        {
          ...claudeWithPack(true),
          profiles: [
            teamProviderProfile({
              profileId: "team-a",
              label: "Team Alpha",
              authStatus: "authenticated",
              personNotice: null,
              apiKeyConfigured: false,
            }),
            teamProviderProfile({
              profileId: "team-b",
              label: "Team Beta",
              authStatus: "authenticated",
              personNotice: null,
              apiKeyConfigured: false,
            }),
          ],
        },
      ],
      "viewer",
      {
        extraHandlers: {
          "host.getRateLimitUsage": (params: unknown) => {
            const profileId =
              typeof params === "object" &&
              params !== null &&
              "profileId" in params &&
              typeof params.profileId === "string"
                ? params.profileId
                : null;
            return claudeRateLimitAnswer(profileId === "team-b" ? 41 : 88);
          },
        },
        listVersion: { major: 10, minor: 20 },
      },
    );

    const panel = await screen.findByRole("tabpanel");
    expect(await within(panel).findByText(/88% used/)).toBeTruthy();
    expect(within(panel).queryByText(/41% used/)).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Add a profile" }),
    ).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Manage" })).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Sign in again" }),
    ).toBeNull();

    await userEvent.click(
      within(panel).getByRole("button", {
        name: "Claude Code profile: Team Alpha",
      }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: /Team Beta/ }),
    );

    expect(await within(panel).findByText(/41% used/)).toBeTruthy();
    expect(within(panel).queryByText(/88% used/)).toBeNull();
    expect(within(panel).getAllByText("Rate limits")).toHaveLength(1);
  });
});
