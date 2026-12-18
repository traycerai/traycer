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
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import {
  ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
  ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION,
} from "@traycer/protocol/host";
import type {
  ProviderCliState,
  ProviderManagedVersions,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  admitCurrentUserToTeamWindow,
  mountTeamPageThroughBoundary,
  mountVerifiedTeamProvidersPage,
  personalPoolSource,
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
  cursorProviderListRow,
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

const GLOBAL_SKILL_CAPS = {
  actionScopes: {
    list: ["global" as const],
    add: [],
    create: ["global" as const],
    import: ["global" as const],
    remove: ["global" as const],
    inspect: ["global" as const],
    edit: ["global" as const],
    update: ["global" as const],
  },
};

const GLOBAL_PLUGIN_CAPS = {
  addModes: ["cli-source" as const],
  marketplaceBrowse: false,
  actionScopes: {
    list: ["global" as const],
    add: ["global" as const],
    remove: ["global" as const],
    setEnabled: ["global" as const],
  },
  traycerSessionToolsNotice: false,
  openChatsApplyNextMessage: false,
};

/** Claude as a computer reports it with a pack, and every section on offer. */
function claudeWithPack(enabled: boolean): ProviderCliState {
  return {
    ...claudeLoginProviderRow(),
    enabled,
    packId: "claude-pack",
    managedVersions: managedVersions(),
    candidates: [
      {
        kind: "bundled",
        path: "/opt/traycer/claude",
        available: true,
        version: "1.2.0",
        versionPending: false,
      },
      {
        kind: "custom",
        path: "/usr/local/bin/claude",
        available: true,
        version: "1.1.0",
        versionPending: false,
      },
    ],
    nativeCapabilities: {
      ...providerState("claude-code", null).nativeCapabilities,
      supportedTabs: ["general", "env", "usage", "mcp", "plugins", "skills"],
      plugins: GLOBAL_PLUGIN_CAPS,
      skills: GLOBAL_SKILL_CAPS,
    },
  };
}

function antigravityWithAccount(): ProviderCliState {
  return {
    ...providerState("antigravity", null),
    enabled: true,
    profiles: [
      teamProviderProfile({
        profileId: "ag-prof-1",
        label: "Work Google",
        authStatus: "authenticated",
        personNotice: null,
        apiKeyConfigured: false,
      }),
    ],
    nativeCapabilities: {
      ...providerState("antigravity", null).nativeCapabilities,
      supportedTabs: ["general", "env", "usage", "mcp", "plugins", "skills"],
      plugins: GLOBAL_PLUGIN_CAPS,
      skills: GLOBAL_SKILL_CAPS,
    },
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
  extraHandlers: Readonly<Record<string, (params: unknown) => unknown>>,
  listVersion: { readonly major: number; readonly minor: number },
): Promise<TeamBoundaryPageHarness> {
  const harness = mountTeamPageThroughBoundary(
    role,
    {
      ...handlers(() => [pack("1.2.0", 3)]),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
      "providers.list": (params: unknown) => ({
        providers: [...providers],
        native: nativeListAnswer(params),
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
  await admit();
  render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
  return harness;
}

function nativeListAnswer(params: unknown): ProvidersListResponse["native"] {
  if (typeof params !== "object" || params === null || !("native" in params)) {
    return null;
  }
  const native = params.native;
  if (typeof native !== "object" || native === null || !("kind" in native)) {
    return null;
  }
  if (native.kind === "skills") {
    return {
      ok: true,
      kind: "skills",
      skills: [
        {
          name: "deploy-checks",
          description: "Verify release readiness.",
          path: "/Users/dev/.claude/skills/deploy-checks",
          source: "provider",
          origin: "owner/repo",
        },
      ],
    };
  }
  if (native.kind === "plugins") {
    return {
      ok: true,
      kind: "plugins",
      plugins: [
        {
          id: "lint-plugin",
          name: "Lint Plugin",
          description: "Runs lint checks.",
          version: "1.0.0",
          enabled: true,
          readOnly: false,
          source: "marketplace",
        },
      ],
    };
  }
  return null;
}

async function mountEnvironment(
  providers: readonly ProviderCliState[],
  role: TeamPageRole,
): Promise<TeamBoundaryPageHarness> {
  return mountEnvironmentWith(providers, role, {}, { major: 10, minor: 20 });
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

describe("an environment's Providers page shows the viewed computer's state", () => {
  it("shows the Managed row version menu and header Refresh control, with no separate pack-policy input box", async () => {
    const harness = await mountEnvironment([claudeWithPack(true)], "editor");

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

    expect(screen.queryByLabelText("claude-pack pinned version")).toBeNull();
    expect(
      await screen.findByRole("button", { name: "claude-pack CLI version" }),
    ).toBeTruthy();
  });

  describe("when the computer reports the provider off", () => {
    const COMPUTER_TABS = ["CLI & Args", "Permissions", "Plugins", "Skills"];
    const ENVIRONMENT_TABS = ["Profiles & Limits", "Env", "MCP"];

    it("reads off on the rail and dims the computer's own sections", async () => {
      await mountEnvironment(
        [claudeWithPack(false), { ...cursorProviderListRow(), enabled: false }],
        "editor",
      );

      await screen.findByRole("tab", { name: "CLI & Args" });
      await waitFor(() => {
        expect(railPieces("Claude Code").subtitle).toBe("off");
      });
      for (const name of COMPUTER_TABS) {
        const pane = await openTab(name);
        expect(pane.hasAttribute("inert"), name).toBe(true);
        expect(
          screen.getByText(
            "Claude Code is off. Turn it on to change its settings.",
          ),
          name,
        ).toBeTruthy();
      }
      for (const name of ENVIRONMENT_TABS) {
        const pane = await openTab(name);
        expect(pane.hasAttribute("inert"), name).toBe(false);
      }
    });

    it("keeps Account live", async () => {
      await mountEnvironment(
        [claudeWithPack(true), { ...cursorProviderListRow(), enabled: false }],
        "editor",
      );

      await userEvent.click(
        await screen.findByRole("button", { name: /^Cursor/ }),
      );
      const pane = await openTab("Account");

      expect(pane.hasAttribute("inert")).toBe(false);
    });

    it("leaves nothing inert while the computer reports it on", async () => {
      await mountEnvironment([claudeWithPack(true)], "editor");

      await screen.findByRole("tab", { name: "CLI & Args" });
      for (const name of [...COMPUTER_TABS, ...ENVIRONMENT_TABS]) {
        const pane = await openTab(name);
        expect(pane.hasAttribute("inert"), name).toBe(false);
      }
      expect(screen.queryByText(/is off\. Turn it on/)).toBeNull();
      expect(railPieces("Claude Code").subtitle).not.toBe("off");
    });

    it("omits 'Turn it on' from the off hint for a viewer", async () => {
      await mountEnvironment([claudeWithPack(false)], "viewer");

      await openTab("Skills");
      expect(
        screen.getByText("Claude Code is off on this computer."),
      ).toBeTruthy();
      expect(screen.queryByText(/Turn it on/)).toBeNull();

      await openTab("CLI & Args");
      expect(
        screen.getByText("Claude Code is off on this computer."),
      ).toBeTruthy();
      expect(screen.queryByText(/Turn it on/)).toBeNull();
    });
  });

  describe("viewer inspection and editor authoring on computer sections", () => {
    const NATIVE_HANDLERS = {
      "workspace.readFile": () => ({
        content: "---\nname: deploy-checks\n---\n\n# Deploy\n",
        truncated: false,
        error: null,
      }),
    };

    it("lets a team viewer open skill details, search plugins, and inspect CLI paths without inert or write controls", async () => {
      await mountEnvironmentWith(
        [claudeWithPack(true)],
        "viewer",
        NATIVE_HANDLERS,
        { major: 10, minor: 20 },
      );

      const cliPane = await openTab("CLI & Args");
      expect(cliPane.hasAttribute("inert")).toBe(false);
      const radios = screen.getAllByRole("radio");
      expect(radios.length).toBeGreaterThan(0);
      for (const radio of radios) {
        expect(radio.hasAttribute("disabled")).toBe(true);
      }
      expect(
        screen.queryByRole("button", { name: /Add custom path/i }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Remove custom path" }),
      ).toBeNull();
      expect(
        await screen.findByRole("button", { name: "claude-pack CLI version" }),
      ).toBeTruthy();

      const skillsPane = await openTab("Skills");
      expect(skillsPane.hasAttribute("inert")).toBe(false);
      expect(screen.queryByRole("button", { name: /Add skill/ })).toBeNull();
      const skillSearch = await screen.findByRole("textbox", {
        name: "Search skills",
      });
      await userEvent.type(skillSearch, "deploy");
      await userEvent.click(
        await screen.findByRole("button", { name: /^Open deploy-checks/ }),
      );
      expect(await screen.findByRole("dialog")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
      await userEvent.keyboard("{Escape}");

      const pluginsPane = await openTab("Plugins");
      expect(pluginsPane.hasAttribute("inert")).toBe(false);
      expect(await screen.findByText("Lint Plugin")).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: /Add from source/i }),
      ).toBeNull();
      expect(screen.queryByRole("switch", { name: /Lint Plugin/i })).toBeNull();
      expect(
        screen.queryByRole("button", { name: /Remove Lint Plugin/i }),
      ).toBeNull();
      const pluginSearch = screen.getByRole("textbox", {
        name: "Search plugins",
      });
      await userEvent.type(pluginSearch, "Lint");
      expect(pluginSearch).toHaveProperty("value", "Lint");
    });

    it("lets a team editor add skills and describes the selected host's skills", async () => {
      await mountEnvironmentWith(
        [claudeWithPack(true)],
        "editor",
        NATIVE_HANDLERS,
        { major: 10, minor: 20 },
      );

      await openTab("Skills");

      expect(
        await screen.findByRole("button", { name: /Add skill/ }),
      ).toBeTruthy();
      expect(
        screen.getByText("Applies to every folder on this host."),
      ).toBeTruthy();
      expect(screen.queryByText(/on every host running/)).toBeNull();
    });

    it("passes the viewed computer's Antigravity account context to Plugins and Skills", async () => {
      const harness = await mountEnvironmentWith(
        [antigravityWithAccount()],
        "editor",
        NATIVE_HANDLERS,
        ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION.version,
      );

      await userEvent.click(
        await screen.findByRole("button", { name: /^Antigravity/ }),
      );
      await openTab("Plugins");
      expect(
        await screen.findByTestId("antigravity-account-scope-bar"),
      ).toBeTruthy();
      expect(await screen.findByText("Lint Plugin")).toBeTruthy();

      await openTab("Skills");
      expect(
        await screen.findByTestId("antigravity-account-scope-bar"),
      ).toBeTruthy();
      expect(
        await screen.findByRole("button", { name: /^Open deploy-checks/ }),
      ).toBeTruthy();

      const nativeKinds = harness
        .paramsOf("providers.list")
        .map((params) =>
          typeof params === "object" && params !== null && "native" in params
            ? params.native
            : null,
        )
        .filter((native) => native !== null);
      expect(nativeKinds).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            providerId: "antigravity",
            kind: "plugins",
            account: { kind: "managed", profileId: "ag-prof-1" },
          }),
          expect.objectContaining({
            providerId: "antigravity",
            kind: "skills",
            account: { kind: "managed", profileId: "ag-prof-1" },
          }),
        ]),
      );
    });

    it("labels an ambient Antigravity account with the viewed computer's name", async () => {
      const ambientAntigravity: ProviderCliState = {
        ...antigravityWithAccount(),
        profiles: [
          {
            ...teamProviderProfile({
              profileId: "ambient",
              label: "Terminal",
              authStatus: "authenticated",
              personNotice: null,
              apiKeyConfigured: false,
            }),
            kind: "ambient",
          },
        ],
      };
      await mountEnvironmentWith(
        [ambientAntigravity],
        "editor",
        NATIVE_HANDLERS,
        ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION.version,
      );

      await userEvent.click(
        await screen.findByRole("button", { name: /^Antigravity/ }),
      );
      await openTab("Plugins");

      expect(await screen.findByText("Local sign-in on Mac mini")).toBeTruthy();
    });

    it("fences plugin mutations from a team page to the edited environment", async () => {
      const harness = await mountEnvironmentWith(
        [claudeWithPack(true)],
        "editor",
        {
          ...NATIVE_HANDLERS,
          "providers.nativeMutate": () => ({
            result: { ok: true, kind: "plugins", plugins: [] },
          }),
        },
        { major: 10, minor: 20 },
      );

      await openTab("Plugins");
      await userEvent.click(
        await screen.findByRole("switch", { name: "Disable Lint Plugin" }),
      );

      await waitFor(() => {
        expect(harness.paramsOf("providers.nativeMutate")).toEqual([
          expect.objectContaining({
            providerId: "claude-code",
            expectedEnvironmentId: "env-a",
          }),
        ]);
      });
    });

    it("opens the target tab for a tab-only deep link to the already selected provider", async () => {
      await mountEnvironment([claudeWithPack(true)], "editor");

      await userEvent.click(
        await screen.findByRole("button", { name: /^Claude Code/ }),
      );
      await openTab("Env");
      expect(
        screen.getByRole("tab", { name: "Env" }).getAttribute("data-state"),
      ).toBe("active");

      act(() => {
        useProvidersFocusStore.setState({
          focusHarnessId: "claude",
          focusTab: "general",
          startSignIn: false,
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

    it("hides Antigravity's Plugins and Skills tabs when the viewed computer is below v10.16", async () => {
      await mountEnvironmentWith(
        [antigravityWithAccount()],
        "editor",
        NATIVE_HANDLERS,
        { major: 10, minor: 15 },
      );

      await userEvent.click(
        await screen.findByRole("button", { name: /^Antigravity/ }),
      );
      await screen.findByRole("tab", { name: "Profiles" });
      expect(screen.queryByRole("tab", { name: "Plugins" })).toBeNull();
      expect(screen.queryByRole("tab", { name: "Skills" })).toBeNull();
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
      "environment.host.list": () => ({ hosts: [reachableHost] }),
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
  negotiateMethodsOn(reachableHost.hostId, methods);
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
      "environment.host.list": () => ({ hosts: [reachableHost] }),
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
  negotiateMethodsOn(reachableHost.hostId, {
    "providers.list": { major: 10, minor: 20 },
    ...LOGIN_METHODS,
  });
  await admit();
  render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
}

describe("a local sign-in on an environment's Providers page", () => {
  it("drops a request whose permission is lost, and starts none when it returns", async () => {
    const harness = await mountSignIn("editor");

    await userEvent.click(
      await screen.findByRole("button", { name: "Sign in on Mac mini" }),
    );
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
    await screen.findByRole("button", { name: "Sign in on Mac mini" });
    expect(
      screen.queryByRole("dialog", { name: "Sign in on Mac mini" }),
    ).toBeNull();
    expect(harness.paramsOf("providers.startLogin")).toHaveLength(1);

    await userEvent.click(
      screen.getByRole("button", { name: "Sign in on Mac mini" }),
    );
    await screen.findByRole("dialog", { name: "Sign in on Mac mini" });
    await waitFor(() => {
      expect(harness.paramsOf("providers.startLogin")).toHaveLength(2);
    });
  });

  it("is offered to Personal on a computer that serves the window read-only", async () => {
    await mountReadOnlyPersonal("owner");

    await userEvent.click(
      await screen.findByRole("button", { name: "Sign in on Mac mini" }),
    );

    expect(
      await screen.findByRole("dialog", { name: "Sign in on Mac mini" }),
    ).toBeTruthy();
  });

  it("is not offered to a viewer on the same read-only computer", async () => {
    await mountReadOnlyPersonal("viewer");

    await screen.findByText("Not signed in");
    expect(
      screen.queryByRole("button", { name: "Sign in on Mac mini" }),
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
      { major: 10, minor: 20 },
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
