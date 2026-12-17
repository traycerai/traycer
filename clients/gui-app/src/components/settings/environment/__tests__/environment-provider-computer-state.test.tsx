import "./team-provider-profiles-test-support";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  railPieces,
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

/** Claude as a computer reports it with a pack, and every section on offer. */
function claudeWithPack(enabled: boolean): ProviderCliState {
  return {
    ...claudeLoginProviderRow(),
    enabled,
    packId: "claude-pack",
    managedVersions: managedVersions(),
    nativeCapabilities: {
      ...providerState("claude-code", null).nativeCapabilities,
      supportedTabs: ["general", "env", "usage", "mcp", "plugins", "skills"],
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

async function mountEnvironment(
  providers: readonly ProviderCliState[],
  role: TeamPageRole,
): Promise<TeamBoundaryPageHarness> {
  const harness = mountTeamPageThroughBoundary(
    role,
    {
      ...handlers(() => [pack("1.2.0", 3)]),
      "environment.host.list": () => ({ hosts: [reachableHost] }),
      "providers.list": () => ({
        providers: [...providers],
        native: null,
        offersSignIns: true,
      }),
    },
    "providers",
  );
  negotiateMethods({
    "providers.list": { major: 10, minor: 20 },
    ...PACK_METHODS,
    ...AUTO_MODE_CATALOG,
  });
  negotiateMethodsOn(reachableHost.hostId, {
    "providers.list": { major: 10, minor: 20 },
    ...PACK_METHODS,
    ...AUTO_MODE_CATALOG,
  });
  await admit();
  render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
  return harness;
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
  it("offers the environment's pack setting and no version menu from the computer", async () => {
    await mountEnvironment([claudeWithPack(true)], "editor");

    await openTab("CLI & Args");

    expect(
      await screen.findByLabelText("claude-pack pinned version"),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "claude-pack CLI version" }),
    ).toBeNull();
    expect(screen.queryByText("Use version")).toBeNull();
  });

  describe("when the computer reports the provider off", () => {
    const COMPUTER_TABS = ["Permissions", "Plugins", "Skills"];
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

    it("keeps the environment's pack setting live in CLI & Args and dims only the computer's part", async () => {
      await mountEnvironment([claudeWithPack(false)], "editor");

      const pane = await openTab("CLI & Args");
      const packField = await screen.findByLabelText(
        "claude-pack pinned version",
      );

      expect(pane.hasAttribute("inert")).toBe(false);
      expect(packField.closest("[inert]")).toBeNull();
      expect(packField.hasAttribute("disabled")).toBe(false);
      expect(
        screen.getByText(
          "Claude Code is off. Turn it on to change its settings.",
        ),
      ).toBeTruthy();
      const computerPart = pane.querySelector("fieldset");
      expect(computerPart?.hasAttribute("inert")).toBe(true);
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
});
