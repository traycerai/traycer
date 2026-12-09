import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  waitFor,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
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

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ navigate: vi.fn() }),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { readonly children: ReactNode }) => (
    <a href="/settings/host">{children}</a>
  ),
  useRouterState: () => "/settings/host",
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
}));
vi.mock("@/components/onboarding/getting-started-checklist", () => ({
  useGettingStartedGuideIsComplete: () => true,
}));
vi.mock("@/components/settings/settings-modal-content", async () => {
  const { usePersonalHostScope } =
    await import("@/components/settings/host-scope/use-host-scope");
  const { PersonalPageFrame } =
    await import("@/components/settings/personal/personal-page-frame");
  function Requester() {
    const scope = usePersonalHostScope();
    return (
      <button
        type="button"
        data-testid="page-requester"
        onClick={() => {
          void scope.client
            ?.request("environment.status", {})
            .catch(() => undefined);
        }}
      >
        {scope.client?.getActiveHostId()}
      </button>
    );
  }
  return {
    SettingsPanelForSection: () => (
      <PersonalPageFrame section="permissions">
        <Requester />
      </PersonalPageFrame>
    ),
  };
});
vi.mock(
  "@/hooks/environment/use-registered-host-environment-statuses",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/environment/use-registered-host-environment-statuses")
      >();
    const { environmentStatusFixture } =
      await import("@/lib/environment/__tests__/environment-test-support");
    const status = environmentStatusFixture({
      principal: null,
      planes: { records: "local", broker: "local", room: "local" },
    });
    const statuses = new Map([
      ["host-a", status],
      ["host-b", status],
      ["host-c", status],
    ]);
    return { ...actual, useRegisteredHostEnvironmentStatuses: () => statuses };
  },
);
vi.mock("@/hooks/environment/use-reread-host-reads-on-focus", () => ({
  useRereadHostReadsOnFocus: () => undefined,
}));
vi.mock(
  "@/components/settings/host-scope/host-scope-gate",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/host-scope/host-scope-gate")
    >()),
    HostMinimumVersionGate: ({ children }: { readonly children: ReactNode }) =>
      children,
  }),
);
vi.mock(
  "@/hooks/host/use-host-negotiated-method-version",
  async (importOriginal) => {
    const versions = new Map([
      ["host-a", { major: 1, minor: 1 }],
      ["host-b", { major: 1, minor: 1 }],
      ["host-c", { major: 1, minor: 1 }],
    ]);
    return {
      ...(await importOriginal<
        typeof import("@/hooks/host/use-host-negotiated-method-version")
      >()),
      useHostNegotiatedMethodVersions: () => versions,
    };
  },
);
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => {
    const membership = () => ({
      state: "ready",
      hosts: harness.members.map((hostId) => ({ hostId, name: hostId })),
      collisions: [],
      retry: () => undefined,
    });
    return {
      useHostsRunningPersonal: () => ({
        state: "ready",
        hosts: harness.members.map((hostId) => ({ hostId, name: hostId })),
        collisions: [],
      }),
      useHostsRunningConfiguration: membership,
      useHostsRunningConfigurationRead: () => ({
        membership: membership(),
        refusalCount: 0,
      }),
    };
  },
);
vi.mock("@/hooks/environment/use-environment-invitations", () => ({
  useEnvironmentInvitationsQuery: () => ({ data: { invitations: [] } }),
  useEnvironmentInvitationsEntryHash: () => "",
  useEnvironmentInvitationAcceptMutation: () => ({
    isPending: false,
    mutate: () => undefined,
  }),
}));
vi.mock("@/hooks/bots/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({ data: { environments: [] }, error: null }),
}));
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
  realSelection: false,
  members: [] as string[],
  clients: {} as Record<string, HostClient<HostRpcRegistry>>,
  requests: [] as string[],
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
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
    useHostOptions: () => {
      const effective = useSelectionAuthorityStore(
        (state) => state.effectiveHostId,
      );
      return hostOptionsFixture({
        hosts: harness.hosts,
        activeHostId: harness.realSelection ? effective : harness.activeHostId,
      });
    },
  };
});

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => {
      if (harness.realSelection) {
        const id = useSelectionAuthorityStore.getState().effectiveHostId;
        if (id) return harness.clients[id];
      }
      if (harness.ambientClient === null) {
        throw new Error("ambient client not installed");
      }
      return harness.ambientClient;
    },
  };
});

vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: (entry: HostDirectoryEntry | null) => {
    if (!harness.realSelection) return harness.overrideClient;
    return entry ? (harness.clients[entry.hostId] ?? null) : null;
  },
}));

vi.mock("@/lib/analytics", () => ({
  Analytics: { getInstance: () => ({ track: () => undefined }) },
  AnalyticsEvent: { HostSelected: "HostSelected" },
}));

import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { HostScopeGate } from "@/components/settings/host-scope/host-scope-gate";
import {
  useHostScope,
  useAccountHostScope,
  useHostScopeFor,
  usePersonalComputerScope,
  usePersonalHostScope,
} from "@/components/settings/host-scope/use-host-scope";
import { serveComputer } from "@/lib/host/test-support/serving-computer";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { SettingsDefaultHost } from "@/components/settings/settings-default-host";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { SettingsSurface } from "@/components/settings/settings-surface";
import { mountSelectionAuthorityBridge } from "@/lib/host/selection-authority-bridge";
import { SelectionEvidenceKernel } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import {
  SelectionAuthorityEngineImpl,
  createIncrementingIncarnationIds,
  silentAuthorityLog,
  CONFIRMED_DEATH_REFUSAL_STREAK,
  RETURN_TO_TARGET_STABILITY_MS,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
import {
  InMemoryAuthorityIdentitySource,
  InMemoryHostFleetSource,
  InMemoryPreferredHostStore,
  createInProcessSelectionAuthorityClient,
  inertLocalHostOutageSignal,
} from "@traycer-clients/shared/host-selection/in-process-selection-authority";
import { createFakeAuthorityClock } from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { RemoteSession } from "@traycer-clients/shared/host-transport/remote/remote-session";
import {
  FakeRelayHost,
  emptyStreamRegistry,
} from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { defineVersionedRpcRegistry } from "@traycer/protocol/framework/index";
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
        <SettingsDefaultHost
          value={
            harness.pageDefault === null
              ? null
              : { hostId: harness.pageDefault }
          }
        >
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
      handlers: {
        "environment.status": () => {
          harness.requests.push(hostId);
          return environmentStatusFixture({
            principal: null,
            planes: { records: "local", broker: "local", room: "local" },
          });
        },
      },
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
  serveComputer(WINDOW_HOST_ID);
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
    defaultHostId: null,
  });
  harness.pageDefault = null;
  harness.realSelection = false;
  harness.members = [];
  harness.clients = {};
  harness.requests = [];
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
      if (activeHostId !== null) serveComputer(activeHostId);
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
    serveComputer(PICKED_HOST_ID);
    harness.ambientClient = makeClient(PICKED_HOST_ID);
    rerender();

    expect(result.current.personal.hostId).toBe(PICKED_HOST_ID);
    expect(result.current.personal.status).toBe("following");
  });
});

describe("usePersonalComputerScope on Traycer cloud", () => {
  it("reads no computer when none is listed", () => {
    // The cloud as the authority derives it: no effective computer, and the
    // pool is the serving peer.
    mountTestSelectionAuthority({ hosts: [], pool: "ready" }).openPool();
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBeNull();
    harness.hosts = [];
    harness.ambientClient = makeClient("pool");

    const { result } = renderHookWithQueryClient(() =>
      usePersonalComputerScope(),
    );

    expect(result.current.host).toBeNull();
    expect(result.current.hostId).toBeNull();
    expect(result.current.client).toBeNull();
  });

  it("reads the first listed computer through its own requester", () => {
    // Both computers are listed but dead, so the authority derives no
    // effective computer and the pool serves.
    const authority = mountTestSelectionAuthority({
      hosts: [WINDOW_HOST_ID, PICKED_HOST_ID].map((hostId) => ({
        hostId,
        kind: "remote" as const,
        teamOwned: false,
        route: "relay" as const,
      })),
      pool: "ready",
    });
    authority.openPool();
    authority.goCold(WINDOW_HOST_ID);
    authority.goCold(PICKED_HOST_ID);
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBeNull();
    harness.hosts = [
      hostRow(WINDOW_HOST_ID, false),
      hostRow(PICKED_HOST_ID, false),
    ];
    harness.ambientClient = makeClient("pool");
    harness.overrideClient = makeClient(WINDOW_HOST_ID);

    const { result } = renderHookWithQueryClient(() =>
      usePersonalComputerScope(),
    );

    expect(result.current.hostId).toBe(WINDOW_HOST_ID);
    expect(result.current.client?.getActiveHostId()).toBe(WINDOW_HOST_ID);
    expect(result.current.hosts.map((host) => host.hostId)).not.toContain(
      "pool",
    );
  });

  it("follows the window's own computer when the cloud is not serving", () => {
    installTwoHosts();

    const { result } = renderHookWithQueryClient(() =>
      usePersonalComputerScope(),
    );

    expect(result.current.hostId).toBe(WINDOW_HOST_ID);
    expect(result.current.status).toBe("following");
  });
});

describe("a scope naming the authority's pick while another computer serves", () => {
  it("is not following, and its client addresses the pick, never the computer that serves", () => {
    harness.hosts = [
      hostRow(WINDOW_HOST_ID, true),
      hostRow(PICKED_HOST_ID, false),
    ];
    harness.activeHostId = WINDOW_HOST_ID;
    // The pick is still connecting while its ready neighbour serves.
    mountTestSelectionAuthority({
      hosts: [WINDOW_HOST_ID, PICKED_HOST_ID].map((hostId) => ({
        hostId,
        kind: "remote" as const,
        teamOwned: false,
        route: "relay" as const,
      })),
      readyComputers: [PICKED_HOST_ID],
      savedPick: WINDOW_HOST_ID,
    });
    expect(useSelectionAuthorityStore.getState()).toMatchObject({
      effectiveHostId: WINDOW_HOST_ID,
      servingPeer: { kind: "computer", hostId: PICKED_HOST_ID },
    });
    harness.ambientClient = makeClient(PICKED_HOST_ID);
    harness.overrideClient = makeClient(WINDOW_HOST_ID);

    const { result } = renderHookWithQueryClient(() =>
      useHostScopeFor({
        scopedHostId: WINDOW_HOST_ID,
        setScopedHostId: () => undefined,
        defaultsToFirstHost: true,
        offlineReadsAway: false,
      }),
    );

    expect(result.current.hostId).toBe(WINDOW_HOST_ID);
    expect(result.current.status).not.toBe("following");
    expect(result.current.client?.getActiveHostId()).toBe(WINDOW_HOST_ID);
    expect(result.current.isViewingActive).toBe(false);
    expect(result.current.activeHostId).toBe(PICKED_HOST_ID);
    expect(result.current.activeHost?.hostId).toBe(PICKED_HOST_ID);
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
    serveComputer(PICKED_HOST_ID);
    useSettingsEnvironmentPickStore.setState({
      pick: null,
      defaultPick: LOCAL_PICK,
      defaultHostId: PICKED_HOST_ID,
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

describe("Settings page across a real relay return", () => {
  it("follows the serving computer through a fallback, a relay return and a new pick", async () => {
    const a = "host-a";
    const b = "host-b";
    const c = "host-c";
    const clock = createFakeAuthorityClock(0);
    const hosts = [a, b, c].map((hostId) => ({
      hostId,
      kind: "remote" as const,
      teamOwned: false,
      route: "relay" as const,
    }));
    const preferredStore = new InMemoryPreferredHostStore();
    const fleet = new InMemoryHostFleetSource({
      revision: 0,
      identityGeneration: 0,
      localHostId: null,
      hosts,
    });
    const engine = new SelectionAuthorityEngineImpl({
      fleet,
      identity: new InMemoryAuthorityIdentitySource("settings-test"),
      preferredStore,
      localHostEnsure: { ensureReady: () => Promise.resolve({ ok: true }) },
      localOutage: inertLocalHostOutageSignal,
      clock,
      newIncarnationId: createIncrementingIncarnationIds(),
      log: silentAuthorityLog,
      poolConfigured: false,
    });
    const client = createInProcessSelectionAuthorityClient(
      engine,
      silentAuthorityLog,
    );
    const kernel = new SelectionEvidenceKernel({
      client,
      now: () => 0,
      log: silentAuthorityLog,
    });
    await kernel.start();
    const bridge = mountSelectionAuthorityBridge({
      client,
      kernel,
      hostLabels: { labelFor: (id) => id },
    });
    const relay = new FakeRelayHost();
    let nextId = 0;
    const session = new RemoteSession({
      hostId: a,
      attachBaseUrl: "wss://relay.test/attach",
      hostStaticPublicKey: relay.hostStaticPublicKey,
      grantProvider: () =>
        Promise.resolve({
          kind: "ok",
          grant: { grant: "fake-grant", expiresInSeconds: 300 },
        }),
      releasedSignOn: null,
      hostToken: () => "fake-host-token",
      auth: null,
      door: null,
      showsNobodySignedIn: false,
      clock: null,
      rpcRegistry: defineVersionedRpcRegistry({}),
      streamRegistry: emptyStreamRegistry,
      webSocketFactory: relay.factory,
      requestId: () => `request-${++nextId}`,
      clientIdentity: TEST_CLIENT_IDENTITY,
      livenessProbe: null,
      evidence: kernel,
    });
    try {
      await new Promise<void>((resolve) => {
        const off = session.subscribeAvailabilityRecovered(() => {
          off();
          resolve();
        });
        session.start();
      });
      kernel.sessionEstablished(b, "b-ready", "remote-relay", undefined);
      await client.activate(a);
      relay.sendHostAttachment("host_detached");
      clock.advance(90_000);
      expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(b);
      harness.realSelection = true;
      harness.hosts = [a, b, c].map((hostId) =>
        hostScopeOptionFixture({
          hostId,
          isLocalMachine: false,
          isActive: hostId === b,
          connectable: true,
          entry: remoteEntry(hostId, null),
        }),
      );
      harness.clients = {
        [a]: makeClient(a),
        [b]: makeClient(b),
        [c]: makeClient(c),
      };
      harness.ambientClient = harness.clients[b];
      harness.overrideClient = harness.clients[b];
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const rendered = render(
        <QueryClientProvider client={queryClient}>
          <SettingsSurface lastPath="/settings/host" />
        </QueryClientProvider>,
      );
      expect(
        screen.getByTestId("environment-picker-trigger").textContent,
      ).toContain(b);
      expect(screen.getByTestId("page-requester").textContent).toBe(b);
      const count = harness.requests.length;
      fireEvent.click(screen.getByTestId("page-requester"));
      await waitFor(() => expect(harness.requests.slice(count)).toEqual([b]));
      act(() => {
        kernel.sessionEstablished(c, "c-ready", "remote-relay", undefined);
        kernel.sessionLost(b, "b-ready", "remote-relay");
        for (let n = 0; n < CONFIRMED_DEATH_REFUSAL_STREAK; n += 1)
          kernel.reportDialRefusal(b, `refusal-${n}`, "remote-relay");
        clock.advance(90_000);
      });
      expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(c);
      expect(
        screen.getByTestId("environment-picker-trigger").textContent,
      ).toContain(c);
      expect(screen.getByTestId("page-requester").textContent).toBe(c);
      {
        const count = harness.requests.length;
        fireEvent.click(screen.getByTestId("page-requester"));
        await waitFor(() => expect(harness.requests.slice(count)).toEqual([c]));
      }
      await act(async () => {
        await new Promise<void>((resolve) => {
          const off = session.subscribeAvailabilityRecovered(() => {
            off();
            resolve();
          });
          relay.sendHostAttachment("host_attached");
        });
        clock.advance(RETURN_TO_TARGET_STABILITY_MS);
      });
      expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(a);
      expect(
        screen.getByTestId("environment-picker-trigger").textContent,
      ).toContain(a);
      expect(screen.getByTestId("page-requester").textContent).toBe(a);
      {
        const count = harness.requests.length;
        fireEvent.click(screen.getByTestId("page-requester"));
        await waitFor(() => expect(harness.requests.slice(count)).toEqual([a]));
      }
      await act(async () => {
        await client.activate(c);
      });
      expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(c);
      expect(
        screen.getByTestId("environment-picker-trigger").textContent,
      ).toContain(c);
      expect(screen.getByTestId("page-requester").textContent).toBe(c);
      {
        const count = harness.requests.length;
        fireEvent.click(screen.getByTestId("page-requester"));
        await waitFor(() => expect(harness.requests.slice(count)).toEqual([c]));
      }
      rendered.unmount();
    } finally {
      session.close();
      bridge.dispose();
      kernel.dispose();
      engine.dispose();
      client.dispose();
    }
  });
});

describe("Settings open while the app moves to another computer", () => {
  const fleet = ["host-a", "host-b", "host-c"].map((hostId) => ({
    hostId,
    kind: "remote" as const,
    teamOwned: false,
    route: "relay" as const,
  }));

  function serveFromA() {
    const authority = mountTestSelectionAuthority({
      hosts: fleet,
      readyComputers: fleet.map((host) => host.hostId),
      savedPick: "host-a",
    });
    harness.realSelection = true;
    harness.hosts = fleet.map((host) =>
      hostScopeOptionFixture({
        hostId: host.hostId,
        isLocalMachine: false,
        isActive: false,
        connectable: true,
        entry: remoteEntry(host.hostId, null),
      }),
    );
    harness.clients = Object.fromEntries(
      fleet.map((host) => [host.hostId, makeClient(host.hostId)]),
    );
    harness.ambientClient = harness.clients["host-a"];
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <SettingsSurface lastPath="/settings/host" />
      </QueryClientProvider>,
    );
    return authority;
  }

  it("keeps the page and reads the computer that serves now", async () => {
    const authority = serveFromA();
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
      "host-a",
    );
    expect(
      screen.getByTestId("environment-picker-trigger").textContent,
    ).toContain("host-a");

    await act(async () => {
      await authority.activate("host-b");
    });

    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
      "host-b",
    );
    expect(
      screen.getByTestId("environment-picker-trigger").textContent,
    ).toContain("host-b");
    expect(screen.getByTestId("page-requester").textContent).toBe("host-b");
    const count = harness.requests.length;
    fireEvent.click(screen.getByTestId("page-requester"));
    await waitFor(() =>
      expect(harness.requests.slice(count)).toEqual(["host-b"]),
    );
  });

  it("keeps a computer the person picked when the app moves again", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "host-b", hostName: "host-b" },
    });
    const authority = serveFromA();
    expect(screen.getByTestId("page-requester").textContent).toBe("host-b");

    await act(async () => {
      await authority.activate("host-c");
    });

    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
      "host-c",
    );
    expect(screen.getByTestId("page-requester").textContent).toBe("host-b");
    const count = harness.requests.length;
    fireEvent.click(screen.getByTestId("page-requester"));
    await waitFor(() =>
      expect(harness.requests.slice(count)).toEqual(["host-b"]),
    );
  });
});

describe("Settings with nothing picked while Traycer cloud serves and the pick is still a computer", () => {
  function HostPage(): ReactNode {
    const scope = useHostScope();
    return (
      <>
        <span data-testid="scope-active">{scope.activeHostId ?? "none"}</span>
        <span data-testid="scope-viewing-active">
          {String(scope.isViewingActive)}
        </span>
        <HostScopeGate scope={scope} skeleton={null}>
          <span data-testid="host-page-body" />
        </HostScopeGate>
      </>
    );
  }

  function openOnCloudWithPickA(members: string[]): void {
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: WINDOW_HOST_ID,
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      readyComputers: [],
      savedPick: WINDOW_HOST_ID,
      pool: "ready",
    }).openPool();
    expect(useSelectionAuthorityStore.getState()).toMatchObject({
      effectiveHostId: WINDOW_HOST_ID,
      servingPeer: { kind: "pool" },
    });
    harness.members = members;
    harness.realSelection = true;
    harness.hosts = [
      hostScopeOptionFixture({
        hostId: WINDOW_HOST_ID,
        isLocalMachine: false,
        isActive: true,
        connectable: true,
        entry: remoteEntry(WINDOW_HOST_ID, null),
      }),
    ];
    harness.clients = { [WINDOW_HOST_ID]: makeClient(WINDOW_HOST_ID) };
    harness.ambientClient = harness.clients[WINDOW_HOST_ID];
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <HostPage />
      </QueryClientProvider>,
    );
  }

  it("names no active computer, and draws no way back to the pick and no notice about it", () => {
    openOnCloudWithPickA([]);

    expect(screen.getByTestId("scope-active").textContent).toBe("none");
    expect(screen.queryByTestId("host-scope-return-to-active")).toBeNull();
    expect(screen.queryByTestId("host-scope-unreachable")).toBeNull();
    expect(document.body.textContent).not.toContain("Can't reach");
    expect(screen.getByTestId("host-scope-empty")).toBeTruthy();
  });
});
