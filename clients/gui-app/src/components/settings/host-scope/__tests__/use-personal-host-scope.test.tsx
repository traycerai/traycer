import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >();
    return { ...actual, MINIMUM_HOST_VERSION: "2.0.0" };
  },
);

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";

// A Personal page in a window bound to one host reads
// THAT host, and a pick made under the Host group moves only the Host group.
// Every panel suite mocks the scope hook, so none of them can see this; here
// the REAL `useHostScope` and `usePersonalHostScope` run over the REAL
// settings pick store, and only the host list and the clients are stood in.

const WINDOW_HOST_ID = "host-window";
const PICKED_HOST_ID = "host-picked";

const harness = vi.hoisted(() => ({
  hosts: [] as HostScopeOption[],
  pageDefault: null as string | null,
  activeHostId: null as string | null,
  ambientClient: null as HostClient<HostRpcRegistry> | null,
  overrideClient: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    selectionAuthority: {
      activate: () => Promise.resolve({ ok: true as const }),
    },
    hostManagement: null,
  }),
}));

vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } = await import("../host-scope-fixture");
  return {
    useHostOptions: () =>
      hostOptionsFixture({
        hosts: harness.hosts,
        activeHostId: harness.activeHostId,
      }),
  };
});

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => {
      if (harness.ambientClient === null) {
        throw new Error("ambient client not installed");
      }
      return harness.ambientClient;
    },
  };
});

vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => harness.overrideClient,
}));

vi.mock("@/lib/analytics", () => ({
  Analytics: { getInstance: () => ({ track: () => undefined }) },
  AnalyticsEvent: { HostSelected: "HostSelected" },
}));

import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  useAccountHostScope,
  useHostScopeFor,
  usePersonalHostScope,
} from "@/components/settings/host-scope/use-host-scope";
import { SettingsDefaultHost } from "@/components/settings/settings-default-host";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

function renderHookWithQueryClient<Result>(callback: () => Result) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  return renderHook(callback, {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <SettingsDefaultHost value={harness.pageDefault}>
          {children}
        </SettingsDefaultHost>
      </QueryClientProvider>
    ),
  });
}

function makeClient(hostId: string): HostClient<HostRpcRegistry> {
  const entry: HostDirectoryEntry = {
    hostId,
    label: hostId,
    kind: "remote",
    websocketUrl: "wss://mock-remote.invalid/rpc",
    version: "2.0.0",
    transportDialability: "dialable",
  };
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === entry.hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `req-personal-scope-${hostId}`,
      handlers: {},
    }),
  });
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-personal-scope",
    }),
  );
  return client.createRequester(entry);
}

function hostRow(hostId: string, isActive: boolean): HostScopeOption {
  return hostScopeOptionFixture({
    hostId,
    isLocalMachine: false,
    isActive,
    connectable: true,
  });
}

function installTwoHosts(): void {
  harness.hosts = [
    hostRow(WINDOW_HOST_ID, true),
    hostRow(PICKED_HOST_ID, false),
  ];
  harness.activeHostId = WINDOW_HOST_ID;
  harness.ambientClient = makeClient(WINDOW_HOST_ID);
  harness.overrideClient = makeClient(PICKED_HOST_ID);
}

function renderBothScopes(initialHostId: string | null) {
  return renderHookWithQueryClient(() => {
    const [scopedHostId, setScopedHostId] = useState(initialHostId);
    return {
      hostGroup: useHostScopeFor({
        scopedHostId,
        setScopedHostId,
        defaultsToFirstHost: true,
        offlineReadsAway: false,
      }),
      personal: usePersonalHostScope(),
    };
  });
}

afterEach(() => {
  cleanup();
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    defaultPick: PERSONAL_PICK,
  });
  harness.pageDefault = null;
  harness.hosts = [];
  harness.activeHostId = null;
  harness.ambientClient = null;
  harness.overrideClient = null;
});

describe("usePersonalHostScope", () => {
  it("does not expose a client for an older remote host even when the host row still has a newer version field", () => {
    const remoteBase = remoteEntry(WINDOW_HOST_ID, null);
    const olderRemote: RemoteHostDirectoryEntry = {
      ...remoteBase,
      version: "9.9.9",
      remoteStatus: {
        ...remoteBase.remoteStatus,
        appVersion: "1.5.4",
      },
    };
    harness.hosts = [
      hostScopeOptionFixture({
        hostId: WINDOW_HOST_ID,
        isLocalMachine: false,
        isActive: true,
        entry: olderRemote,
      }),
    ];
    harness.activeHostId = WINDOW_HOST_ID;
    harness.ambientClient = makeClient(WINDOW_HOST_ID);
    harness.overrideClient = makeClient(WINDOW_HOST_ID);

    const { result } = renderHookWithQueryClient(() => usePersonalHostScope());

    expect(result.current.status).toBe("unreachable");
    expect(harness.overrideClient).not.toBeNull();
    expect(result.current.client).toBeNull();
  });

  it("uses the held page computer's requester while the window serves another computer", () => {
    installTwoHosts();
    harness.pageDefault = PICKED_HOST_ID;
    const { result } = renderHookWithQueryClient(() => useAccountHostScope());
    expect(result.current.activeHostId).toBe(WINDOW_HOST_ID);
    expect(result.current.client?.getActiveHostId()).toBe(PICKED_HOST_ID);
  });

  it("reads the window's own host while the Host group is pointed at another host", () => {
    installTwoHosts();
    const { result } = renderBothScopes(PICKED_HOST_ID);

    expect(result.current.hostGroup.hostId).toBe(PICKED_HOST_ID);
    expect(result.current.hostGroup.isViewingActive).toBe(false);
    expect(result.current.personal.hostId).toBe(WINDOW_HOST_ID);
    expect(result.current.personal.isViewingActive).toBe(true);
    expect(result.current.personal.status).toBe("following");
    expect(result.current.personal.client).toBe(harness.ambientClient);
  });

  it("is moved by no pick: a pick under the Host group changes only the Host group", () => {
    installTwoHosts();
    const { result } = renderBothScopes(null);
    expect(result.current.hostGroup.hostId).toBe(WINDOW_HOST_ID);
    expect(result.current.personal.hostId).toBe(WINDOW_HOST_ID);

    act(() => {
      result.current.hostGroup.setHostId(PICKED_HOST_ID);
    });

    expect(result.current.hostGroup.hostId).toBe(PICKED_HOST_ID);
    expect(result.current.personal.hostId).toBe(WINDOW_HOST_ID);
  });

  it("offers no way to re-point itself: its setter changes neither scope", () => {
    installTwoHosts();
    const { result } = renderBothScopes(null);

    act(() => {
      result.current.personal.setHostId(PICKED_HOST_ID);
    });

    expect(result.current.personal.hostId).toBe(WINDOW_HOST_ID);
    expect(result.current.hostGroup.hostId).toBe(WINDOW_HOST_ID);
  });

  it.each([
    { active: "the window's host, unlisted", activeHostId: WINDOW_HOST_ID },
    { active: "none", activeHostId: null },
  ])(
    "reads no other computer while the window's host is out of the settled lists (active: $active), and the window's host once it is back",
    ({ activeHostId }) => {
      installTwoHosts();
      const { result, rerender } = renderHookWithQueryClient(() => ({
        personal: usePersonalHostScope(),
        account: useAccountHostScope(),
      }));
      expect(result.current.personal.hostId).toBe(WINDOW_HOST_ID);

      harness.hosts = [hostRow(PICKED_HOST_ID, false)];
      harness.activeHostId = activeHostId;
      rerender();
      const during = {
        personal: result.current.personal.hostId,
        account: result.current.account.hostId,
      };

      installTwoHosts();
      rerender();

      expect(during).toEqual({ personal: null, account: null });
      expect(result.current.personal.hostId).toBe(WINDOW_HOST_ID);
      expect(result.current.account.hostId).toBe(WINDOW_HOST_ID);
    },
  );

  it("follows the window when the window's own host changes", () => {
    installTwoHosts();
    const { result, rerender } = renderBothScopes(PICKED_HOST_ID);
    expect(result.current.personal.hostId).toBe(WINDOW_HOST_ID);

    harness.hosts = [
      hostRow(WINDOW_HOST_ID, false),
      hostRow(PICKED_HOST_ID, true),
    ];
    harness.activeHostId = PICKED_HOST_ID;
    harness.ambientClient = makeClient(PICKED_HOST_ID);
    rerender();

    expect(result.current.personal.hostId).toBe(PICKED_HOST_ID);
    expect(result.current.personal.status).toBe("following");
  });
});

describe("usePersonalHostScope under the Environment dropdown's pick", () => {
  const LOCAL_PICK = {
    kind: "local",
    hostId: PICKED_HOST_ID,
    hostName: "Old laptop",
  } as const;

  it("reads a Local row's computer, while the account scope stays on the window's host", () => {
    installTwoHosts();
    useSettingsEnvironmentPickStore.setState({ pick: LOCAL_PICK });

    const { result } = renderHookWithQueryClient(() => ({
      personal: usePersonalHostScope(),
      account: useAccountHostScope(),
    }));

    expect(result.current.personal.hostId).toBe(PICKED_HOST_ID);
    expect(result.current.personal.isViewingActive).toBe(false);
    expect(result.current.personal.client).toBe(harness.overrideClient);
    expect(result.current.account.hostId).toBe(WINDOW_HOST_ID);
    expect(result.current.account.client).toBe(harness.ambientClient);
  });

  it("reads the default Local row when the person has picked nothing", () => {
    installTwoHosts();
    useSettingsEnvironmentPickStore.setState({
      pick: null,
      defaultPick: LOCAL_PICK,
    });

    const { result } = renderHookWithQueryClient(() => usePersonalHostScope());

    expect(result.current.hostId).toBe(PICKED_HOST_ID);
  });

  it("returns to the window's host when the pick goes back to Personal, and stays there for a team", () => {
    installTwoHosts();
    useSettingsEnvironmentPickStore.setState({ pick: LOCAL_PICK });
    const { result } = renderHookWithQueryClient(() => usePersonalHostScope());
    expect(result.current.hostId).toBe(PICKED_HOST_ID);

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
    });
    expect(result.current.hostId).toBe(WINDOW_HOST_ID);

    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: "env-team" });
    });
    expect(result.current.hostId).toBe(WINDOW_HOST_ID);
  });

  it("is not re-pointed by the Host group's pick while a Local row is picked", () => {
    installTwoHosts();
    useSettingsEnvironmentPickStore.setState({ pick: LOCAL_PICK });
    const { result } = renderBothScopes(null);

    act(() => {
      result.current.hostGroup.setHostId(WINDOW_HOST_ID);
    });

    expect(result.current.personal.hostId).toBe(PICKED_HOST_ID);
  });
});
