import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";

const harness = vi.hoisted(() => ({
  hosts: [] as HostScopeOption[],
  activeHostId: null as string | null,
  membershipState: "ready" as "ready" | "loading" | "failed",
  membershipHostIds: [] as string[],
  listsResolved: true,
}));

vi.mock("@/providers/use-runner-host", () => {
  const runnerHost = {
    selectionAuthority: {
      activate: () => Promise.resolve({ ok: true as const }),
    },
    hostManagement: null,
  };
  return {
    useRunnerHost: () => runnerHost,
    useRunnerHostOrNull: () => runnerHost,
  };
});
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } = await import("../host-scope-fixture");
  return {
    useHostOptions: () =>
      hostOptionsFixture({
        hosts: harness.listsResolved ? harness.hosts : [],
        activeHostId: harness.activeHostId,
        listsResolved: harness.listsResolved,
        isLoading: !harness.listsResolved,
      }),
  };
});
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningConfiguration: () => ({
      hosts: harness.membershipHostIds.map((hostId) => ({
        hostId,
        name: hostId,
      })),
      state: harness.membershipState,
      collisions: [],
      retry: () => undefined,
      thisComputerUnread: false,
      hiddenRunning: false,
      readFailed: false,
    }),
  }),
);
vi.mock("@/components/settings/host-scope/use-settings-host-entry", () => ({
  useSettingsHostEntry: () => ({ failed: false, retry: () => undefined }),
}));
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => harnessClient,
  };
});
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: (target: HostDirectoryEntry | null) =>
    target === null ? null : harnessClient,
}));
vi.mock("@/lib/analytics", () => ({
  Analytics: { getInstance: () => ({ track: () => undefined }) },
  AnalyticsEvent: { HostSelected: "HostSelected" },
}));

let harnessClient: HostClient<HostRpcRegistry>;

import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { useHostScope } from "@/components/settings/host-scope/use-host-scope";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { SettingsEnvironmentPickPersistLifecycleBridge } from "@/providers/settings-environment-pick-persist-lifecycle-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import { settingsEnvironmentPickKey } from "@/lib/persist";
import { browserTabId } from "@/lib/browser-tab-identity";
import { HostScopeGate } from "@/components/settings/host-scope/host-scope-gate";
import { ConfigurationHostAnswer } from "@traycer-clients/shared/environment/configuration-hosts";
import {
  environmentCloudQuery,
  ENVIRONMENT_CLOUD_QUERY_SCOPE,
} from "@/hooks/environment/use-environment-cloud";
import { hostQueryKeys } from "@/lib/query-keys";
import { sandboxHostListItemFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

function renderHookWithQueryClient<Result>(callback: () => Result) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  return renderHook(callback, {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

function makeClient(): HostClient<HostRpcRegistry> {
  const entry: HostDirectoryEntry = {
    hostId: "ambient",
    label: "Ambient",
    kind: "remote",
    websocketUrl: "wss://mock-remote.invalid/rpc",
    version: "1.1.11",
    transportDialability: "dialable",
  };
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) => (hostId === entry.hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-settings-scope",
      handlers: {},
    }),
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok" }),
  );
  return client.createRequester(entry);
}

function installHosts(): void {
  harnessClient = makeClient();
  harness.hosts = [
    hostScopeOptionFixture({
      hostId: "host-b",
      isLocalMachine: false,
      isActive: false,
    }),
    hostScopeOptionFixture({
      hostId: "host-a",
      isLocalMachine: false,
      isActive: true,
    }),
    hostScopeOptionFixture({
      hostId: "host-c",
      isLocalMachine: false,
      isActive: false,
    }),
  ];
  harness.activeHostId = "host-a";
  harness.membershipHostIds = ["host-a", "host-b"];
  harness.membershipState = "ready";
  useSettingsEnvironmentPickStore.setState({
    pick: PERSONAL_PICK,
    defaultPick: PERSONAL_PICK,
  });
}

afterEach(() => {
  cleanup();
  useSettingsHostScopeStore.getState().reset();
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    defaultPick: PERSONAL_PICK,
  });
  harness.hosts = [];
  harness.activeHostId = null;
  harness.membershipHostIds = [];
  harness.membershipState = "ready";
  harness.listsResolved = true;
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  window.localStorage.clear();
});

describe("Settings host scope membership", () => {
  it("keeps a remembered person-owned computer with no placement, then shows it gone after removal", () => {
    installHosts();
    const hostId = "host-b";
    const directoryEntry: HostDirectoryEntry = {
      hostId,
      label: "Returned computer",
      kind: "remote",
      websocketUrl: "wss://fixture.invalid/rpc",
      version: "1.5.0",
      transportDialability: "dialable",
      owner: { kind: "user", id: "user-a" },
    };
    const item = {
      ...sandboxHostListItemFixture(hostId, null, false),
      kind: "personal" as const,
      owner: { kind: "user" as const, id: "user-a" },
    };
    harness.hosts = [
      hostScopeOptionFixture({
        hostId,
        name: "Returned computer",
        isLocalMachine: false,
        isActive: false,
        entry: directoryEntry,
        item,
      }),
    ];
    harness.membershipHostIds = [];
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "user-a" },
      shareableTeams: [],
    });
    useSettingsHostScopeStore
      .getState()
      .selectHost(PERSONAL_PICK, { hostId, name: "Returned computer" });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    const catalogKey = [
      ...hostQueryKeys.method<HostRpcRegistry, "environment.list">(
        ENVIRONMENT_CLOUD_QUERY_SCOPE,
        "environment.list",
        {},
      ),
      "user-a",
      [],
    ];
    client.setQueryData(catalogKey, {
      environments: [
        {
          environmentId: "team-one",
          ownerKind: "organization",
          ownerId: "team-one",
          roomId: "room-one",
          label: "Team",
          effectiveRole: "owner",
          kind: "team",
          hostCount: 0,
          providerHandle: null,
        },
      ],
    });
    client.setQueryData(
      environmentCloudQuery(
        "environment.host.list",
        { environmentId: "team-one" },
        "user-a",
        [],
      ).queryKey,
      new ConfigurationHostAnswer([]),
    );
    function Content() {
      const scope = useHostScope();
      return (
        <HostScopeGate scope={scope} skeleton={null}>
          <p>Own settings for {scope.hostId}</p>
        </HostScopeGate>
      );
    }
    const view = render(
      <QueryClientProvider client={client}>
        <Content />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Own settings for host-b")).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId,
      hostName: "Returned computer",
    });
    act(() => {
      harness.hosts = [];
    });
    view.rerender(
      <QueryClientProvider client={client}>
        <Content />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("host-scope-vanished").textContent).toContain(
      "Returned computer is no longer here.",
    );
    expect(screen.queryByText("Own settings for host-b")).toBeNull();
  });

  it("chooses the first filtered option and remembers explicit hosts by environment", () => {
    installHosts();
    const { result, rerender } = renderHookWithQueryClient(() =>
      useHostScope(),
    );

    expect(result.current.hostId).toBe("host-b");

    act(() => result.current.setHostId("host-a"));
    act(() => {
      harness.membershipHostIds = ["host-b", "host-c"];
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: "team-one" });
    });
    rerender();
    expect(result.current.hostId).toBe("host-b");

    act(() => result.current.setHostId("host-c"));
    act(() => {
      harness.membershipHostIds = ["host-a", "host-b"];
      useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
    });
    rerender();
    expect(result.current.hostId).toBe("host-a");

    act(() => {
      harness.membershipHostIds = ["host-b", "host-c"];
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: "team-one" });
    });
    rerender();
    expect(result.current.hostId).toBe("host-c");
  });

  it("keeps the named host vanished when membership no longer includes it", () => {
    installHosts();
    useSettingsHostScopeStore.getState().selectHost(PERSONAL_PICK, {
      hostId: "host-gone",
      name: "Old workstation",
    });
    const { result } = renderHookWithQueryClient(() => useHostScope());

    expect(result.current.hostId).toBeNull();
    expect(result.current.vanishedHostId).toBe("host-gone");
    const vanishedSelection = result.current.vanishedSelection;
    expect(vanishedSelection?.name).toBe("Old workstation");
    act(() => vanishedSelection?.forget());
    expect(result.current.hostId).toBe("host-b");
    expect(result.current.vanishedHostId).toBeNull();
  });

  it("counts a Host picker choice as the person's act, so a write that waited from before it does not land", () => {
    installHosts();
    const { result } = renderHookWithQueryClient(() => useHostScope());
    // An invitation's Accept, still waiting on its answer.
    const accept = useSettingsEnvironmentPickStore.getState().startFollow();

    act(() => result.current.setHostId("host-a"));
    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .followPick(accept, { kind: "team", environmentId: "team-one" });
    });

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(result.current.hostId).toBe("host-a");
  });

  it("opens a reload on the saved computer, not the first member, though the Overview opens before the host lists answer", () => {
    installHosts();
    harness.listsResolved = false;
    useSettingsEnvironmentPickStore.setState({ pick: null });
    window.localStorage.setItem(
      settingsEnvironmentPickKey("user-a", browserTabId()),
      JSON.stringify({
        state: {
          pick: PERSONAL_PICK,
          host: { environment: "personal", hostId: "host-a", name: "host-a" },
        },
        version: 1,
      }),
    );
    const { result, rerender } = renderHook(() => useHostScope(), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={new QueryClient()}>
          <SettingsEnvironmentPickPersistLifecycleBridge />
          {children}
        </QueryClientProvider>
      ),
    });
    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-a", username: "user-a" },
      });
    });

    // The Overview's opening is an act, on whichever computer the page shows.
    act(() => {
      useSettingsEnvironmentPickStore.getState().startFollow();
    });
    harness.listsResolved = true;
    rerender();

    expect(result.current.hostId).toBe("host-a");
  });

  it.each(["loading", "failed"] as const)(
    "selects no host while membership is %s",
    (membershipState) => {
      installHosts();
      harness.membershipState = membershipState;
      const { result } = renderHookWithQueryClient(() => useHostScope());

      expect(result.current.hostId).toBeNull();
      expect(result.current.client).toBeNull();
      expect(result.current.isLoading).toBe(membershipState === "loading");
      expect(result.current.listsFailed).toBe(membershipState === "failed");
    },
  );
});
