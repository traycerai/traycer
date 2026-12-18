import "./team-provider-profiles-test-support";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import type {
  ProviderCliState,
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
  mountTeamPageThroughBoundary,
  mountVerifiedTeamProvidersPage,
  personalPoolSource,
  teamAwaitLoginSignInRequestAnswer,
  teamLoginStartedAnswer,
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
} from "./team-providers-test-support";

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

function claudeWithPack(enabled: boolean): ProviderCliState {
  return {
    ...claudeLoginProviderRow(),
    enabled,
    packId: "claude",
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
    readonly extraHandlers?: Readonly<Record<string, (params: unknown) => unknown>>;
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
  };
  negotiateMethods(methods);
  negotiateMethodsOn(reachableHost.hostId, methods);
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

describe("an environment's Providers page follows cloud items without dialing remote computers", () => {
  it("offers the environment's static pack setting and no host version menu or N-host dial", async () => {
    const harness = await mountEnvironment([claudeWithPack(true)], "editor", []);

    await openTab("CLI & Args");

    expect(await screen.findByLabelText("claude pinned version")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "claude CLI version" }),
    ).toBeNull();
    expect(screen.queryByText("Use version")).toBeNull();
    expect(harness.paramsOf("providers.list")).toEqual([]);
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
      await mountEnvironmentWith(
        [claudeWithPack(true)],
        "viewer",
        {},
      );

      const cliPane = await openTab("CLI & Args");
      expect(cliPane.hasAttribute("inert")).toBe(false);
      const managed = await screen.findByTestId("environment-cli-managed");
      expect(within(managed).getByText("Managed")).toBeTruthy();
      expect(within(managed).getByText("1.2.0")).toBeTruthy();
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

    it("keeps Antigravity's Plugins and Skills tabs off the cloud environment page", async () => {
      await mountEnvironmentWith(
        [providerState("antigravity", null)],
        "editor",
        {},
      );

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
