// Hosts ▸ Overview, through the real panel, gate and computer actions, while
// Traycer cloud serves and no computer is reachable. The scope is the
// Overview suites' own boundary (`useHostScope` stood in); the cloud and the
// account's sandbox lists are the external boundary.
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";

const harness = vi.hoisted(() => ({
  scope: {} as Record<string, unknown>,
  auth: {
    environmentCloud: () => ({ onOriginSignIn: () => true }),
    createSandbox:
      vi.fn<
        (input: SandboxCreateRequest) => Promise<SandboxCreateFetchResult>
      >(),
    listSandboxes: vi.fn<() => Promise<SandboxListFetchResult>>(),
  },
  entry: null as HostDirectoryEntry | null,
  runnerHost: null as IRunnerHost | null,
}));

vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/settings/host-scope/use-host-scope")
      >();
    const { hostScopeFixture } =
      await import("@/components/settings/host-scope/host-scope-fixture");
    return {
      ...actual,
      useHostScope: () => hostScopeFixture(harness.scope),
      // The Overview's upgrade card counts the window's hosts.
      useHostScopeFor: () => hostScopeFixture(harness.scope),
    };
  },
);
vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  const { auth } = harness;
  const directory = {
    awaitsFirstListing: () => false,
    knownHostIds: () => [],
    getLocalEntry: () => null,
    getLocalHostId: () => null,
    refresh: () => Promise.resolve(),
    findById: (hostId: string) =>
      harness.entry?.hostId === hostId ? harness.entry : null,
    onChange: () => ({ dispose: () => undefined }),
  };
  // The panel names a client only to ask it for a requester; none is called.
  const hostClient = {
    createRequester: () => undefined,
    createRequesterForHostId: () => undefined,
    resolveHostById: () => null,
    getRequestContext: () => null,
    getRequestContextUserId: () => null,
    onChange: () => () => undefined,
  };
  const binding = { auth, directory, hostClient, hostId: null };
  return {
    ...actual,
    useHostBinding: () => binding,
    useHostClient: () => hostClient,
  };
});
vi.mock("@/hooks/auth/use-auth-user-query", async () => {
  const { userWith, userSubscription } =
    await import("@/lib/sandboxes/__tests__/auth-user-fixture");
  const data = userWith(
    userSubscription({
      totalPlanCredits: 100,
      consumedFromPlan: 0,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: 100,
    }),
    [],
  );
  return { useAuthUser: () => ({ data }) };
});
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", async () => {
  const { readinessCatalogue } =
    await import("@/lib/sandboxes/__tests__/sandbox-catalogue-fixture");
  const result = {
    data: readinessCatalogue({ warm: 0, coldCreateMeasuredMs: 60_000 }),
    isError: false,
  };
  return { useSandboxCatalogue: () => result };
});
vi.mock("@/hooks/sandboxes/use-sandbox-defaults", () => {
  const lookup = () => null;
  return { useSandboxDefaultsLookup: () => lookup };
});
vi.mock("@/hooks/sandboxes/use-team-bundle-balances", () => {
  const balance = () => 0;
  return { useTeamBundleBalances: () => balance };
});
vi.mock("@/lib/host/use-durable-stream-transport", () => {
  const open = () => ({ close: () => undefined });
  return { useDurableStreamTransportFactory: () => open };
});

vi.mock("@/hooks/sandboxes/use-sandbox-settings-status", () => ({
  useSandboxSettingsStatus: () => ({ data: undefined }),
}));

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SandboxCreateRequest } from "@traycer/protocol/host/sandbox-control";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type {
  SandboxCreateFetchResult,
  SandboxListFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { createInertSelectionAuthorityClient } from "@traycer-clients/shared/test-fixtures/selection-authority";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { HostSettingsPanel } from "@/components/settings/panels/host-settings-panel";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  clearSandboxPageRequest,
  useSandboxPageRequestStore,
} from "@/stores/sandboxes/sandbox-page-request-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import { sandboxListReadBoundary } from "@/hooks/sandboxes/use-sandbox-list-query";

const NEW_HOST_ID = "sandbox-under-test";
const SANDBOX = {
  hostId: NEW_HOST_ID,
  kind: "sandbox",
  teamOwned: false,
  route: "relay" as const,
} as const;
let authority: SelectionAuthorityFixture;

beforeEach(() => {
  authority = mountTestSelectionAuthority({ hosts: [], pool: "ready" });
  harness.scope = { host: null, status: "unreachable" };
  harness.entry = null;
  harness.auth.createSandbox.mockReset();
  harness.auth.listSandboxes.mockReset();
  harness.runnerHost = createFakeRunnerHost({
    selectionAuthority: createInertSelectionAuthorityClient(),
  });
});

afterEach(() => {
  cleanup();
  clearSandboxPageRequest();
  setSystemTabModalApi(null);
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useSelectionAuthorityStore.getState().reset();
});

function renderOverview(): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  if (harness.runnerHost === null) throw new Error("runner host not built");
  render(
    <RunnerHostProvider runnerHost={harness.runnerHost}>
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <HostSettingsPanel />
        </TooltipProvider>
      </QueryClientProvider>
    </RunnerHostProvider>,
  );
  return client;
}

describe("Hosts ▸ Overview while Traycer cloud serves and no computer is reachable", () => {
  it("a brand-new account is offered a sandbox or a computer, and is told nothing about installing a host", () => {
    renderOverview();

    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).not.toBeNull();
    // Settings starts a Personal sandbox only: no team rows behind a chevron.
    expect(
      screen.queryByRole("button", { name: "Host: none selected" }),
    ).toBeNull();
    expect(screen.queryByText("No hosts yet")).toBeNull();
    expect(screen.queryByText(/Install the Traycer host/)).toBeNull();
    expect(screen.queryByText("No hosts to show")).toBeNull();
  });

  it("an offline computer keeps its own line, adds the two buttons, and has no way back to a computer that is not there", () => {
    harness.scope = {
      host: hostScopeOptionFixture({
        hostId: "offline-computer",
        name: "Office Linux",
        isLocalMachine: false,
        connectable: false,
      }),
      status: "unreachable",
      activeHost: null,
      activeHostId: null,
      isViewingActive: false,
    };
    renderOverview();

    expect(
      screen.getByTestId("host-overview-offline-notice").textContent,
    ).toContain("Can't reach Office Linux");
    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull();
  });

  it("a team's Environment pick with no host keeps the plain notice and offers no sandbox", () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    harness.scope = {
      host: null,
      status: "unreachable",
      accountHasRegisteredHost: true,
    };
    renderOverview();

    expect(screen.getByText("No hosts to show")).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();
  });

  it("a stopped Personal sandbox keeps its offline notice and offers no second sandbox", () => {
    harness.scope = {
      host: hostScopeOptionFixture({
        hostId: "stopped-sandbox",
        name: "Personal sandbox",
        isLocalMachine: false,
        connectable: false,
        kind: "sandbox",
        sandbox: {
          state: "stopped",
          registryState: "stopped",
          frozen: false,
          summary: null,
          teamOwned: false,
          ownerKind: "user",
        },
      }),
      status: "unreachable",
      activeHost: null,
      activeHostId: null,
      isViewingActive: false,
    };
    renderOverview();

    expect(
      screen.getByTestId("host-overview-offline-notice").textContent,
    ).toContain("Can't reach Personal sandbox");
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();
  });

  it("a brand-new account whose entry check failed gets Try again beside the two buttons, and it retries", () => {
    const retry = vi.fn();
    harness.scope = {
      host: null,
      status: "unreachable",
      retryEntryStatus: retry,
    };
    renderOverview();

    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(retry).toHaveBeenCalledOnce();
  });

  it.each([
    { settings: "can open", published: true },
    { settings: "cannot open, as during the tour", published: false },
  ])(
    "asks for a started sandbox's page only while Settings can open: $settings",
    async ({ published }) => {
      if (published) {
        setSystemTabModalApi(systemTabModalApiFixture(() => undefined));
      }
      authority.publishFleet([SANDBOX], null);
      authority.connectComputer(NEW_HOST_ID);
      harness.entry = sandboxHostEntry(NEW_HOST_ID, null);
      const accepted = sandboxSummaryFixture({
        id: "sbx_under_test",
        displayName: "Personal workbench",
        hostId: NEW_HOST_ID,
        state: "awake",
      });
      let sentBeforeAnswer = 0;
      harness.auth.createSandbox.mockImplementation(() => {
        sentBeforeAnswer = sandboxListReadBoundary();
        return Promise.resolve({
          kind: "ok",
          accepted: {
            sandboxId: accepted.id,
            hostId: NEW_HOST_ID,
            sandbox: accepted,
          },
        });
      });
      harness.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [] },
      });
      renderOverview();
      const start = screen.getByRole("button", { name: "Start a sandbox" });

      fireEvent.click(start);

      // The press is over once its button is free again.
      await waitFor(() =>
        expect(harness.auth.createSandbox).toHaveBeenCalledOnce(),
      );
      await waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));
      expect(harness.auth.createSandbox.mock.calls[0]?.[0]).toMatchObject({
        environmentId: null,
        os: "linux",
      });
      expect(useSandboxPageRequestStore.getState().request).toEqual(
        published
          ? {
              sandboxId: accepted.id,
              // Only a list read sent after the create's answer can say the
              // sandbox is gone.
              created: { summary: accepted, listBoundary: sentBeforeAnswer },
              returnTo: null,
            }
          : null,
      );
      expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
        kind: "pool",
      });
    },
  );
});
