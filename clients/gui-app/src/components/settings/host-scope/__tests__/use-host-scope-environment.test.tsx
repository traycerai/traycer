import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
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
  membershipState: "ready" as "ready" | "loading" | "failed",
  membershipHostIds: [] as string[],
  membershipReadFailed: false,
  listsResolved: true,
}));

vi.mock("@/providers/use-runner-host", () => {
  const runnerHost = {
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
        readHosts: () => harness.hosts,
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
      isMemberAtDispatch: (hostId: string) =>
        harness.membershipHostIds.includes(hostId),
      collisions: [],
      retry: () => undefined,
      thisComputerUnread: false,
      readFailed: harness.membershipReadFailed,
    }),
  }),
);
vi.mock("@/components/settings/host-scope/use-settings-host-entry", () => ({
  useSettingsHostEntry: () => ({
    failed: false,
    retry: () => undefined,
    placedOutsidePersonal: (hostId: string) => hostId === "host-c",
  }),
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
let harnessClient: HostClient<HostRpcRegistry>;

import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { useHostScope } from "@/components/settings/host-scope/use-host-scope";
import {
  PERSONAL_PICK,
  UNRESOLVED_PICK,
} from "@/lib/settings-environment-pages";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { SettingsEnvironmentPickPersistLifecycleBridge } from "@/providers/settings-environment-pick-persist-lifecycle-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import { settingsEnvironmentPickKey } from "@/lib/persist";
import { browserTabId } from "@/lib/browser-tab-identity";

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
  harness.membershipHostIds = ["host-a", "host-b"];
  harness.membershipState = "ready";
  harness.membershipReadFailed = false;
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
    defaultHostId: null,
  });
  harness.hosts = [];
  harness.membershipHostIds = [];
  harness.membershipState = "ready";
  harness.membershipReadFailed = false;
  harness.listsResolved = true;
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  window.localStorage.clear();
});

describe("Settings host scope membership", () => {
  it.each(["directory", "membership"] as const)(
    "rejects a %s withdrawal through the retained selection callback",
    (withdrawal) => {
      installHosts();
      const teamPick = { kind: "team" as const, environmentId: "team-one" };
      useSettingsEnvironmentPickStore.getState().setPick(teamPick);
      useSettingsHostScopeStore.getState().selectHost(teamPick, {
        hostId: "host-a",
        name: "host-a",
      });
      const { result } = renderHookWithQueryClient(() => useHostScope());
      const selectHost = result.current.setHostId;
      const before = useSettingsHostScopeStore.getState().hostByEnvironment;

      if (withdrawal === "directory") {
        harness.hosts = harness.hosts.filter(
          (host) => host.hostId !== "host-b",
        );
      } else {
        harness.membershipHostIds = harness.membershipHostIds.filter(
          (hostId) => hostId !== "host-b",
        );
      }

      let accepted: boolean | void = false;
      act(() => {
        accepted = selectHost("host-b");
      });

      expect(accepted).toBe(false);
      expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual(
        before,
      );
    },
  );

  it("chooses the first filtered option and remembers explicit hosts by environment", () => {
    installHosts();
    const { result, rerender } = renderHookWithQueryClient(() =>
      useHostScope(),
    );

    expect(result.current.hostId).toBe("host-b");

    act(() => {
      result.current.setHostId("host-a");
    });
    act(() => {
      harness.membershipHostIds = ["host-b", "host-c"];
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: "team-one" });
    });
    rerender();
    expect(result.current.hostId).toBe("host-b");

    act(() => {
      result.current.setHostId("host-c");
    });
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

  it("allows an explicit pick while Personal is showing its default for a moved computer", () => {
    installHosts();
    useSettingsHostScopeStore.getState().selectHost(PERSONAL_PICK, {
      hostId: "host-c",
      name: "Moved computer",
    });
    const { result } = renderHookWithQueryClient(() => useHostScope());
    expect(result.current.hostId).toBe("host-b");
    act(() => {
      result.current.setHostId("host-a");
    });
    expect(result.current.hostId).toBe("host-a");
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal?.hostId,
    ).toBe("host-a");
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

    act(() => {
      result.current.setHostId("host-a");
    });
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

  it("offers list recovery when membership failed during a pending host entry", () => {
    installHosts();
    harness.membershipReadFailed = true;
    useSettingsEnvironmentPickStore.getState().setPick({
      kind: "team",
      environmentId: "team-one",
    });
    useSettingsHostScopeStore.getState().requestHost("host-b");

    const { result } = renderHookWithQueryClient(() => useHostScope());

    expect(result.current.isLoading).toBe(false);
    expect(result.current.listsFailed).toBe(true);
    expect(result.current.hostId).toBeNull();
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

  // `use-host-scope.ts` is in `REACT_COMPILER_REGRESSION_FILES` (vitest.config.ts),
  // so these run through React Compiler.
  it("accepts a host pick after the default environment resolves from unresolved, while rejecting a stale callback across a configuration change", () => {
    installHosts();
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-a",
          kind: "local",
          teamOwned: false,
          route: "relay",
        },
        {
          hostId: "host-b",
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      localHostId: "host-a",
      readyComputers: ["host-a", "host-b"],
      pool: "disabled",
    });
    useSettingsEnvironmentPickStore.setState({
      pick: null,
      defaultPick: UNRESOLVED_PICK,
      defaultHostId: null,
    });

    const { result } = renderHookWithQueryClient(() => useHostScope());

    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setDefaultPick(PERSONAL_PICK, "host-a");
    });

    expect(result.current.hostId).toBe("host-b");
    expect(result.current.readHostAtDispatch("host-a")?.hostId).toBe("host-a");

    let accepted: boolean | void = false;
    act(() => {
      accepted = result.current.setHostId("host-a");
    });
    expect(accepted).toBe(true);
    expect(result.current.hostId).toBe("host-a");

    // A callback captured before a synchronous configuration switch must still
    // be refused before React re-renders.
    const staleSelect = result.current.setHostId;
    useSettingsEnvironmentPickStore
      .getState()
      .setPick({ kind: "team", environmentId: "team-one" });

    expect(staleSelect("host-b")).toBe(false);
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment["team:team-one"],
    ).toBeUndefined();
  });

  it("accepts a host pick after an account switch advances the viewer generation", () => {
    installHosts();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "user-a" },
    });

    const { result } = renderHookWithQueryClient(() => useHostScope());
    const staleSelect = result.current.setHostId;

    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-b", username: "user-b" },
      });
    });

    expect(staleSelect("host-a")).toBe(false);
    expect(result.current.readHostAtDispatch("host-a")?.hostId).toBe("host-a");

    let accepted: boolean | void = false;
    act(() => {
      accepted = result.current.setHostId("host-a");
    });
    expect(accepted).toBe(true);
    expect(result.current.hostId).toBe("host-a");
  });
});
