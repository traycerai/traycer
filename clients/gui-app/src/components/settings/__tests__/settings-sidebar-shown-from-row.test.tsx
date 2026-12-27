import {
  focusManager,
  hashKey,
  queryOptions,
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { remoteEntry as fixtureRemoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { queryKeys } from "@/lib/query-keys";
import { CONFIGURATION_HOSTS_HIDDEN_NOTICE } from "@/components/settings/host-scope/configuration-hosts-hidden-copy";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import type { IHostManagement } from "@traycer-clients/shared/platform/runner-host";
import type {
  UpdateHostVersionPolicyFetchResult,
  UpdateHostVersionPolicyInput,
} from "@traycer-clients/shared/host-client/host-version-policy-fetcher";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { ServiceStatusSnapshot } from "@traycer-clients/shared/platform/runner-host";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  buildOverviewManagement,
  makeInstalledRecord,
  selectHostOverviewTab,
} from "@/components/settings/panels/__tests__/host-overview-test-support";

const harness = vi.hoisted(() => ({
  hostIds: [] as string[],
  /** The account's host lists are still on their first read. */
  isLoading: false,
  activeHostId: "host-a" as string | null,
  personalMembershipHostIds: ["host-x"],
  /** How the picked configuration's member read stands. */
  membershipState: "ready" as "ready" | "loading" | "failed",
  clients: {} as Record<string, HostClient<HostRpcRegistry>>,
  currentClient: null as HostClient<HostRpcRegistry> | null,
  statusCalls: {} as Record<string, number>,
  labelResolverHostIds: [] as string[],
  scopedHostId: null as string | null,
  fleetHostIds: [] as string[],
  observeStatus: true,
  /** While set, X's `environment.status` read stays in flight until it settles. */
  statusRead: null as PromiseWithResolvers<EnvironmentStatusResponseV14> | null,
  showPanel: false,
  standInNotices: true,
  management: null as IHostManagement | null,
  messengers: {} as Record<string, MockHostMessenger<HostRpcRegistry>>,
  accountRemovals: [] as string[],
  finishDeregister: null as (() => void) | null,
  /** X's account record; `resetState` gives X one, as every listed row has. */
  xItem: null as HostListItem | null,
  xIsLocalMachine: false,
  /** This machine's service, read only while X is this machine. */
  xService: undefined as ServiceStatusSnapshot | undefined,
  policyWrites: [] as {
    readonly hostId: string;
    readonly input: UpdateHostVersionPolicyInput;
  }[],
}));

const fixtures = vi.hoisted(() => ({
  /** Uplink up is `connectable`; uplink down is `offline`. `clientCloud` stays ok. */
  registryItem: (
    hostId: string,
    displayName: string,
    connectivity: "connectable" | "offline",
  ): HostListItem => ({
    hostId,
    displayName,
    platform: "darwin-arm64",
    kind: "personal",
    publicKey: "pk",
    createdAt: "2026-03-03T12:00:00Z",
    updatePolicy: "manual",
    status: {
      connectivity,
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.0.0",
      lastSeenAt: "2026-03-03T12:00:00Z",
    },
  }),
}));

// The rows come from the real builder, so registration, routability and health
// follow the account record, the directory entry, this machine's service and
// the selection authority's leases exactly as they do in the app.
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const { buildHostScopeOptions } =
    await import("@/components/settings/host-scope/host-scope-model");
  const { localEntry, remoteEntry: fixtureRemoteEntry } =
    await import("@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures");
  const hostAItem = fixtures.registryItem("host-a", "Host A", "connectable");
  // Listed with no route, so nothing dials A.
  const hostAEntry: HostDirectoryEntry = {
    ...fixtureRemoteEntry("host-a", null),
    websocketUrl: null,
  };
  const remoteEntry = (
    hostId: string,
    sandbox: null,
  ): RemoteHostDirectoryEntry => {
    const entry = fixtureRemoteEntry(hostId, sandbox);
    const version = "2.0.0";
    return {
      ...entry,
      version,
      remoteStatus: { ...entry.remoteStatus, appVersion: version },
    };
  };
  const xEntry = (): HostDirectoryEntry =>
    harness.xIsLocalMachine
      ? {
          ...localEntry,
          hostId: "host-x",
          label: "Host X",
          version: "2.0.0",
        }
      : remoteEntry("host-x", null);
  // One object per account record, so X keeps its identity across renders.
  let cached: {
    readonly key: string;
    readonly hosts: readonly HostScopeOption[];
  } | null = null;
  return {
    useHostOptions: () => {
      const leases = useSelectionAuthorityStore((state) => state.leases);
      const authorityAttached = useSelectionAuthorityStore(
        (state) => state.attached,
      );
      const key = JSON.stringify([
        harness.hostIds,
        harness.activeHostId,
        harness.xItem,
        harness.xIsLocalMachine,
        harness.xService,
        leases,
        authorityAttached,
      ]);
      if (cached?.key !== key) {
        const listed = new Set(harness.hostIds);
        const xItem = harness.xItem;
        cached = {
          key,
          hosts: buildHostScopeOptions({
            directory: [
              ...(listed.has("host-a") ? [hostAEntry] : []),
              ...(listed.has("host-x") ? [xEntry()] : []),
            ],
            registry: [
              ...(listed.has("host-a") ? [hostAItem] : []),
              ...(listed.has("host-x") && xItem !== null ? [xItem] : []),
            ],
            localHostId: harness.xIsLocalMachine ? "host-x" : null,
            activeHostId: harness.activeHostId,
            localService: harness.xService,
            localPlatform: null,
            hasLiveSession: () => false,
            leases,
            authorityAttached,
            localHostSettingUp: false,
            localHostTerminalRunNote: null,
            sandboxes: [],
            sandboxListFailed: false,
            nowMs: 0,
          }),
        };
      }
      return hostOptionsFixture({
        hosts: cached.hosts,
        isLoading: harness.isLoading,
      });
    },
  };
});

vi.mock(
  "@/components/settings/environment/use-environment-status-model",
  () => ({
    useEnvironmentStatusModel: () => ({
      picker: {
        localRows: [],
        defaultPick: { kind: "personal" as const },
      },
      statuses: new Map(),
    }),
  }),
);

vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => {
    const membership = () => ({
      hosts: harness.personalMembershipHostIds.map((hostId) => ({
        hostId,
        name: hostId === "host-x" ? "Host X" : "Host A",
      })),
      state: harness.membershipState,
      isMemberAtDispatch: (hostId: string) =>
        harness.personalMembershipHostIds.includes(hostId),
      thisComputerUnread: false,
      readFailed: harness.membershipState === "failed",
      retry: () => undefined,
    });
    return {
      useHostsRunningPersonal: () => ({
        hosts: [],
        state: "ready" as const,
        thisComputerUnread: false,
        readFailed: false,
        retry: () => undefined,
      }),
      useHostsRunningConfiguration: membership,
      useHostsRunningConfigurationRead: () => ({
        membership: membership(),
        refusalCount: 0,
      }),
    };
  },
);

vi.mock(
  "@/hooks/environment/use-host-environment-bindings-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/environment/use-host-environment-bindings-query")
      >();
    return {
      ...actual,
      useHostEnvironmentBindings: () => ({
        byHostId: new Map(),
        accountByHostId: new Map(),
        ownSettingsHostIds: [],
        failedHostIds: [],
        retryFailed: () => undefined,
      }),
    };
  },
);

vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersion: () => null,
  useHostNegotiatedMethodVersions: () => new Map(),
}));

vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: (target: { readonly hostId: string } | null) =>
    target === null ? null : (harness.clients[target.hostId] ?? null),
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => harness.currentClient,
  useHostBinding: () => ({
    hostClient: {
      createRequesterForHostId: (hostId: string) =>
        harness.clients[hostId] ?? null,
      resolveHostById: (hostId: string) =>
        harness.clients[hostId]?.resolveHostById(hostId) ?? null,
    },
    directory: null,
    auth: {
      currentAuthEra: () => ({
        identity: "test-user",
        credentialGeneration: 1,
      }),
      getRequestContextProvider: () => ({
        onChange: () => () => undefined,
        onBearerRotated: () => () => undefined,
        onSessionVerified: () => () => undefined,
      }),
      chosenSignIn: () => ({
        identityGeneration: 1,
        accountGeneration: 1,
        sessionFamily: null,
        userId: "test-user",
      }),
      signInCurrent: () => true,
      environmentCloud: () => ({ onOriginSignIn: () => true }),
      deregisterHostFromAccount: (hostId: string) => {
        harness.accountRemovals.push(hostId);
        return new Promise<{ readonly kind: "ok" }>((resolve) => {
          harness.finishDeregister = () => resolve({ kind: "ok" });
        });
      },
      updateHostVersionPolicy: (
        hostId: string,
        input: UpdateHostVersionPolicyInput,
      ): Promise<UpdateHostVersionPolicyFetchResult> => {
        harness.policyWrites.push({ hostId, input });
        return Promise.resolve({
          kind: "ok",
          result: {
            hostId,
            updatePolicy: input.updatePolicy ?? "manual",
            desiredVersion: null,
          },
        });
      },
    },
  }),
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    refreshHostFleet: () => undefined,
    hostManagement: harness.management,
  }),
  useRunnerHostOrNull: () => null,
}));

// These harnesses replace the whole host runtime, so there is no session cache
// or auth service for the hold to join; its own rows run the real runtime.
vi.mock("@/hooks/host/use-hold-nobody-signed-in-session", () => ({
  useHoldNobodySignedInSession: () => undefined,
}));

vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHostsPollLiveness: () => undefined,
  // The Overview's upgrade card counts the account's hosts.
  useRegisteredHosts: () => ({ data: { hosts: [] } }),
}));

vi.mock("@/hooks/host/use-refresh-host-directory-on-open", () => ({
  useRefreshHostDirectoryOnOpen: () => undefined,
}));
vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => null,
}));
vi.mock("@/providers/settings-density-context", () => ({
  useSettingsDensity: () => "compact",
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => false,
}));

vi.mock("@/hooks/host/use-fleet-update-views", async () => {
  const { UNKNOWN_FLEET_UPDATE_VIEW } =
    await import("@/lib/host/fleet-update/fleet-update-view");
  return {
    useFleetUpdateViews: (hostIds: readonly string[]) => {
      harness.fleetHostIds = [...hostIds];
      return () => UNKNOWN_FLEET_UPDATE_VIEW;
    },
  };
});

vi.mock("@/hooks/environment/use-host-environment-labels", async () => {
  const { useQueries } = await import("@tanstack/react-query");
  const { queryKeys: keys } = await import("@/lib/query-keys");
  return {
    useHostEnvironmentLabelResolver: (
      hostIds: readonly string[],
      scopedHostId: string | null,
    ) => {
      harness.labelResolverHostIds = [...hostIds];
      harness.scopedHostId = scopedHostId;
      useQueries({
        queries: hostIds.map((hostId) =>
          queryOptions({
            queryKey: keys.hostMethod<HostRpcRegistry, "environment.status">(
              hostId,
              "environment.status",
              {},
            ),
            queryFn: ({ signal }) => {
              const client = harness.clients[hostId];
              return client.requestWithSignal("environment.status", {}, signal);
            },
            enabled: hostId === scopedHostId,
            retry: false,
          }),
        ),
      });
      return () => null;
    },
  };
});

vi.mock("@/components/layout/sidebar-artwork", () => ({
  SidebarArtwork: () => null,
}));
vi.mock("@/components/settings/settings-search-box", () => ({
  SettingsSearch: () => null,
}));
vi.mock("@/providers/keybinding-context", () => ({
  singleDigitLeaderDigitFor: () => "1",
  useSettingsLeaderModifierForIndex: () => null,
}));
vi.mock("@/components/onboarding/getting-started-checklist", () => ({
  useGettingStartedGuideIsComplete: () => true,
}));
vi.mock(
  "@/components/settings/environment/environment-sidebar-switcher",
  () => ({
    EnvironmentSidebarGroupTop: (props: { readonly label: string }) => (
      <h2>{props.label}</h2>
    ),
  }),
);
vi.mock("@/components/settings/host-scope/add-host-dialog", () => ({
  AddHostDialog: () => null,
}));

import { HOST_UPDATE_REQUIRED_DETAIL } from "@/components/settings/host-scope/host-health";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { HostOverviewNotices } from "@/components/settings/panels/host-overview-notices";
import { HostSettingsPanel } from "@/components/settings/panels/host-settings-panel";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { useHostScope } from "@/components/settings/host-scope/use-host-scope";
import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import { appHostDoorObserver } from "@/lib/host/host-door-observer";
import { useAuthStore } from "@/stores/auth/auth-store";
import { RetryableTransportError } from "@traycer-clients/shared/host-transport/host-messenger";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import {
  clearHostDoorState,
  hostDoorStateFor,
  noteHostDoorState,
} from "@/stores/host/host-door-state-store";
import { DoorClearStatusRead } from "@/components/host/door-clear-status-read";
import { createAppQueryClient } from "@/lib/query-client";
import { subscribeDoorStateClearedByAdmission } from "@/lib/host/host-door-observer";

/** The computer Settings waits on; its row is the use-host-options double's. */
const X = { hostId: "host-x" } as const;

function localService(
  state: ServiceStatusSnapshot["state"],
): ServiceStatusSnapshot {
  const running = state === "running";
  return {
    state,
    version: state === "not-installed" ? null : "2.0.0",
    listenUrl: running ? "ws://127.0.0.1:4917/rpc" : null,
    pid: running ? 4242 : null,
  };
}

function mountAuthorityForX() {
  return mountTestSelectionAuthority({
    hosts: [
      {
        hostId: "host-a",
        kind: "remote",
        teamOwned: false,
        route: "relay" as const,
      },
      {
        hostId: X.hostId,
        kind: harness.xIsLocalMachine ? "local" : "remote",
        teamOwned: false,
        route: "relay" as const,
      },
    ],
    localHostId: harness.xIsLocalMachine ? X.hostId : null,

    readyComputers: ["host-a", X.hostId],
    pool: "disabled",
  });
}

/** X's door says it is older than this app supports: the needs-update row. */
function markXOlderHost(): void {
  noteHostDoorState({
    hostId: X.hostId,
    kind: "older-host",
    detail: { code: "UNAUTHORIZED", doorReason: null },
  });
}

const STATUS_CALL_CAP = 3;

/** X's door refuses this app for good: the row shows whatever X's reads do. */
function refuseXForGood(): void {
  noteHostDoorState({
    hostId: X.hostId,
    kind: "not-a-member",
    detail: { code: "FORBIDDEN", doorReason: "not_a_member" },
  });
}

/** X's row in the account's registry: a computer it knows and can configure. */
function registryItemForX(): HostListItem {
  return {
    hostId: X.hostId,
    displayName: "Host X",
    platform: "darwin-arm64",
    kind: "personal",
    publicKey: "pk",
    createdAt: "2026-03-03T12:00:00Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: null,
    },
    updatePolicy: "manual",
  };
}

function makeClients(): void {
  const messengers = Object.fromEntries(
    harness.hostIds.map((hostId) => [
      hostId,
      new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => `req-settings-sidebar-${hostId}`,
        handlers: {
          "environment.status": () => {
            if (hostId === "host-x") {
              const calls = (harness.statusCalls[hostId] ?? 0) + 1;
              harness.statusCalls[hostId] = calls;
              if (harness.statusRead !== null)
                return harness.statusRead.promise;
              // Only the status-only row can loop (a rail re-read ends the row
              // it shows); past the cap the read never settles, so it ends.
              if (calls > STATUS_CALL_CAP) return new Promise(() => undefined);
            }
            return Promise.reject(new Error("status read refused"));
          },
        },
      }),
    ]),
  );
  harness.messengers = messengers;
  const spines = Object.fromEntries(
    Object.entries(messengers).map(([hostId, messenger]) => {
      const spine = new HostClient<HostRpcRegistry>({
        registry: hostRpcRegistry,
        invalidator: { invalidateHostScope: () => undefined },
        findHostById: (requestedHostId): RemoteHostDirectoryEntry | null => {
          if (requestedHostId !== hostId) return null;
          const entry = fixtureRemoteEntry(hostId, null);
          const version = "2.0.0";
          return {
            ...entry,
            version,
            remoteStatus: { ...entry.remoteStatus, appVersion: version },
          };
        },
        messenger,
      });
      spine.setRequestContext(
        createRequestContextFixture({
          origin: "renderer",
          bearerToken: "token",
        }),
      );
      return [hostId, spine];
    }),
  );
  const spine = spines["host-a"];
  harness.currentClient = spine.createRequesterForHostId("host-a");
  harness.clients = Object.fromEntries(
    Object.entries(spines).map(([hostId, hostSpine]) => [
      hostId,
      hostSpine.createRequesterForHostId(hostId),
    ]),
  );
}

function makeInstalledManagement(): IHostManagement {
  return buildOverviewManagement({
    installedRecord: vi.fn(() => Promise.resolve(makeInstalledRecord("1.4.2"))),
  });
}

function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function xRegistryItem(connectivity: "connectable" | "offline"): HostListItem {
  return fixtures.registryItem(X.hostId, "Host X", connectivity);
}

function shownFromRow(): string {
  return screen.getByTestId("scope-shown-from-row").textContent;
}

function renderShownPanel(queryClient: QueryClient): void {
  harness.showPanel = true;
  harness.observeStatus = false;
  renderPage(queryClient);
}

function healthLabel(): string {
  return screen.getByTestId("host-identity-health").textContent;
}

function expectNamesHostX(): void {
  expect(
    screen.getByTestId("host-identity-card").getAttribute("aria-label"),
  ).toContain("Host X");
  expect(screen.queryByTestId("settings-host-switcher")).toBeNull();
}

function HostScopePage(): React.ReactNode {
  const scope = useHostScope();
  return (
    <>
      <SettingsSidebar
        mode={{
          kind: "modal",
          activeSection: "host",
          onSelect: () => undefined,
        }}
        variant="rail"
      />
      {harness.showPanel ? <HostSettingsPanel /> : null}
      {harness.observeStatus ? <StatusObserver /> : null}
      <span data-testid="scope-shown-from-row">
        {scope.shownFromRow ? "row" : "placed"}
      </span>
      {harness.standInNotices ? (
        <HostOverviewNotices
          offlineNotice={null}
          offlineRetry={scope.retryEntryStatus}
          offlineRetryPending={false}
          computerNeeded={false}
          operation={null}
          updateFailure={null}
          drainGate={null}
        />
      ) : null}
    </>
  );
}

function StatusObserver(): React.ReactNode {
  useQuery(
    queryOptions({
      queryKey: queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
        "host-x",
        "environment.status",
        {},
      ),
      queryFn: ({ signal }) => {
        const client = harness.clients["host-x"];
        return client.requestWithSignal("environment.status", {}, signal);
      },
      refetchOnMount: false,
      retryOnMount: false,
      retry: false,
    }),
  );
  return null;
}

async function seedStatusError(queryClient: QueryClient): Promise<void> {
  const client = harness.clients["host-x"];
  await queryClient
    .fetchQuery(
      queryOptions({
        queryKey: queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
          "host-x",
          "environment.status",
          {},
        ),
        queryFn: ({ signal }) =>
          client.requestWithSignal("environment.status", {}, signal),
        retry: false,
      }),
    )
    .catch(() => undefined);
  expect(harness.statusCalls["host-x"]).toBe(1);
  harness.statusCalls["host-x"] = 0;
}

function renderPage(queryClient: QueryClient) {
  return render(
    <QueryClientProvider client={queryClient}>
      <HostScopePage />
    </QueryClientProvider>,
  );
}

/** The header's "⋯", which Radix opens on the pointer going down. */
function openHeaderMenu(hostName: string): void {
  fireEvent.pointerDown(
    screen.getByRole("button", { name: `More actions for ${hostName}` }),
    { button: 0 },
  );
}

function resetState(): void {
  harness.hostIds = ["host-a", "host-x"];
  harness.isLoading = false;
  harness.activeHostId = "host-a";
  harness.personalMembershipHostIds = ["host-x"];
  harness.membershipState = "ready";
  harness.clients = {};
  harness.currentClient = null;
  harness.statusCalls = {};
  harness.labelResolverHostIds = [];
  harness.scopedHostId = null;
  harness.fleetHostIds = [];
  harness.observeStatus = true;
  harness.statusRead = null;
  harness.showPanel = false;
  harness.standInNotices = true;
  harness.management = null;
  harness.messengers = {};
  harness.accountRemovals = [];
  harness.finishDeregister = null;
  harness.xItem = xRegistryItem("connectable");
  harness.xIsLocalMachine = false;
  harness.xService = undefined;
  harness.policyWrites = [];
  useSelectionAuthorityStore.getState().reset();
  useSettingsEnvironmentPickStore.setState({
    pick: PERSONAL_PICK,
    defaultPick: PERSONAL_PICK,
  });
  useSettingsHostScopeStore.getState().reset();
  clearHostDoorState("host-x");
}

beforeEach(() => {
  resetState();
});

afterEach(() => {
  cleanup();
  resetState();
});

describe("<SettingsSidebar /> while a named host is shown from its row", () => {
  it("keeps the refused status read idle until Try again and keeps naming X", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    makeClients();
    await seedStatusError(queryClient);
    act(() => carryViewedHostIntoSettingsScope(X.hostId));
    // The sidebar no longer names the computer. Naming it means the panel,
    // and a refused status read stays idle until Try again either way.
    harness.showPanel = true;
    renderPage(queryClient);

    await waitFor(() => expectNamesHostX());
    expect(harness.labelResolverHostIds).toEqual([]);
    expect(harness.scopedHostId).toBeNull();
    expect(harness.fleetHostIds).toEqual([]);
    expect(harness.statusCalls["host-x"]).toBe(0);

    const tryAgain = screen.getAllByRole("button", { name: "Try again" });
    fireEvent.click(tryAgain[0]);
    await waitFor(() => {
      const state = queryClient.getQueryState(
        queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
          "host-x",
          "environment.status",
          {},
        ),
      );
      expect(harness.statusCalls["host-x"]).toBe(1);
      expect(state?.status).toBe("error");
      expect(state?.fetchStatus).toBe("idle");
    });
    expectNamesHostX();
    expect(harness.statusCalls["host-x"]).toBe(1);
  });

  it("does not reread status while a terminally refused row remains visible", () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    makeClients();
    act(() => {
      carryViewedHostIntoSettingsScope(X.hostId);
      refuseXForGood();
    });
    harness.observeStatus = false;
    harness.showPanel = true;
    renderPage(queryClient);
    expectNamesHostX();
    expect(harness.statusCalls["host-x"] ?? 0).toBe(0);
    expect(harness.labelResolverHostIds).toEqual([]);
    expect(harness.fleetHostIds).toEqual([]);
  });

  it("keeps the rail and Overview on the same refused host", () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    makeClients();
    harness.showPanel = true;
    harness.observeStatus = false;
    act(() => {
      carryViewedHostIntoSettingsScope(X.hostId);
      refuseXForGood();
    });
    renderPage(queryClient);

    expectNamesHostX();
    expect(
      screen.getByText("Status, updates and maintenance for Host X."),
    ).not.toBeNull();
    expect(
      screen.getByTestId("host-overview-offline-notice").textContent,
    ).toContain("Host X");
    expect(harness.statusCalls["host-x"] ?? 0).toBe(0);
  });

  it("offers removal and Try again on the Overview of an X nobody is signed in on, without the host's sentence", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    makeClients();
    harness.xItem = registryItemForX();
    harness.showPanel = true;
    harness.standInNotices = false;
    harness.observeStatus = false;
    act(() => {
      carryViewedHostIntoSettingsScope(X.hostId);
      appHostDoorObserver(X.hostId).refused({
        code: "UNAUTHORIZED",
        reason:
          "Host is not provisioned - run `traycer login` on the host machine to authorize it",
        retryable: false,
        doorReason: "not_provisioned",
        incompatibleMethods: null,
        upgradeGuidance: null,
      });
    });
    renderPage(queryClient);

    expect(
      await screen.findByText(
        "Can't reach Host X. Auto-update settings still apply at its next check-in; everything else here needs a connection.",
      ),
    ).toBeTruthy();
    openHeaderMenu("Host X");
    expect(
      screen.getByRole("menuitem", { name: "Remove from account…" }),
    ).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("traycer login");
    expect(harness.statusCalls["host-x"] ?? 0).toBe(0);
  });

  /** The page a demoted row of X is, once Try again's read is in flight. */
  async function pressTryAgainOnDemotedX(queryClient: QueryClient) {
    renderPage(queryClient);
    await waitFor(() => expect(shownFromRow()).toBe("row"));
    expect(harness.statusCalls["host-x"] ?? 0).toBe(0);
    const read = Promise.withResolvers<EnvironmentStatusResponseV14>();
    harness.statusRead = read;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(harness.statusCalls["host-x"]).toBe(1));
    return read;
  }

  it.each([
    { kind: "host-claimed", doorReason: "host_claimed", retryable: false },
    {
      kind: "nobody-signed-in",
      doorReason: "not_provisioned",
      retryable: true,
    },
  ] as const)(
    "keeps the row view of an X whose door says $kind through Try again's read, in flight and refused",
    async ({ doorReason, retryable }) => {
      const queryClient = newQueryClient();
      makeClients();
      harness.xItem = registryItemForX();
      harness.observeStatus = false;
      act(() => {
        carryViewedHostIntoSettingsScope(X.hostId);
        appHostDoorObserver(X.hostId).refused({
          code: "UNAUTHORIZED",
          reason: "refused at the host door",
          retryable,
          doorReason,
          incompatibleMethods: null,
          upgradeGuidance: null,
        });
      });

      const read = await pressTryAgainOnDemotedX(queryClient);
      expect(shownFromRow()).toBe("row");
      act(() => {
        read.reject(new Error("status read refused"));
      });
      await waitFor(() => {
        const state = queryClient.getQueryState(
          queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
            "host-x",
            "environment.status",
            {},
          ),
        );
        expect(state?.status).toBe("error");
        expect(state?.fetchStatus).toBe("idle");
      });

      expect(shownFromRow()).toBe("row");
      expect(harness.statusCalls["host-x"]).toBe(1);
    },
  );

  it.each([null, "enrolment-broken"] as const)(
    "goes back to waiting while Try again's read of a status-only demoted X is in flight, and returns to the row view when it is refused (door state: %s)",
    async (doorKind) => {
      const queryClient = newQueryClient();
      makeClients();
      harness.xItem = registryItemForX();
      harness.observeStatus = false;
      await seedStatusError(queryClient);
      act(() => {
        carryViewedHostIntoSettingsScope(X.hostId);
        if (doorKind !== null)
          noteHostDoorState({
            hostId: X.hostId,
            kind: doorKind,
            detail: { code: "UNAUTHORIZED", doorReason: null },
          });
      });

      const read = await pressTryAgainOnDemotedX(queryClient);
      expect(shownFromRow()).toBe("placed");
      act(() => {
        read.reject(new Error("status read refused"));
      });

      await waitFor(() => expect(shownFromRow()).toBe("row"));
      expect(harness.statusCalls["host-x"]).toBe(1);
    },
  );

  /*
   * The window's read of a computer's status when an admitted open clears its
   * door state (`DoorClearStatusRead`): the rows from here to the next test,
   * and the helpers they use, are one block.
   */
  const NOBODY_SIGNED_IN_REFUSAL = {
    code: "UNAUTHORIZED",
    reason: "refused at the host door",
    retryable: true,
    doorReason: "not_provisioned",
    incompatibleMethods: null,
    upgradeGuidance: null,
  } as const;

  const HOST_CLAIMED_REFUSAL = {
    ...NOBODY_SIGNED_IN_REFUSAL,
    retryable: false,
    doorReason: "host_claimed",
  } as const;

  const MEMBERSHIP_REMOVED_REFUSAL = {
    ...NOBODY_SIGNED_IN_REFUSAL,
    code: "TEAM_MEMBERSHIP_REQUIRED",
    retryable: false,
    doorReason: "membership_removed",
  } as const;

  /** What a status read ends on when its attempt lost the connection. */
  function lostConnection(): RetryableTransportError {
    return new RetryableTransportError({
      requestId: "request-1",
      method: "environment.status",
      code: "RPC_ERROR",
      message: "socket closed",
      fatalDetails: null,
      replaySafetyFromKey: false,
    });
  }

  function xStatusState(queryClient: QueryClient) {
    return queryClient.getQueryState(statusKeyOf(X.hostId));
  }

  /** Waits for X's status read to end in the error it keeps. */
  async function statusReadFailed(queryClient: QueryClient): Promise<void> {
    await waitFor(() => {
      const state = xStatusState(queryClient);
      expect(state?.status).toBe("error");
      expect(state?.fetchStatus).toBe("idle");
    });
  }

  /**
   * Every fetch of X's status this query cache starts, counted as it starts:
   * a fetch dispatches its `fetch` action synchronously inside the call that
   * starts it, so an effect that starts one has counted it by the end of the
   * `act` that ran the effect.
   */
  function recordStatusFetches(
    queryClient: QueryClient,
    hostId: string,
  ): () => number {
    let started = 0;
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "fetch" &&
        event.query.queryHash === hashKey(statusKeyOf(hostId))
      )
        started += 1;
    });
    onTestFinished(unsubscribe);
    return () => started;
  }

  function statusKeyOf(hostId: string) {
    return queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
      hostId,
      "environment.status",
      {},
    );
  }

  /** A computer whose door clears after the case's own act, to show its end. */
  const SENTINEL_HOST_ID = "host-sentinel";

  /** The window's one `DoorClearStatusRead`, mounted as the root mounts it. */
  function mountDoorClearStatusRead(queryClient: QueryClient): void {
    render(
      <QueryClientProvider client={queryClient}>
        <DoorClearStatusRead />
      </QueryClientProvider>,
    );
  }

  /** `hostId`'s status read, refused, kept in the cache as its error. */
  async function storeStatusError(
    queryClient: QueryClient,
    hostId: string,
  ): Promise<void> {
    const client = harness.clients[hostId];
    await queryClient
      .fetchQuery(
        queryOptions({
          queryKey: statusKeyOf(hostId),
          queryFn: ({ signal }) =>
            client.requestWithSignal("environment.status", {}, signal),
          retry: false,
        }),
      )
      .catch(() => undefined);
    expect(queryClient.getQueryState(statusKeyOf(hostId))?.status).toBe(
      "error",
    );
  }

  /**
   * A real admitted clear of the sentinel computer, over its stored error,
   * awaited until its read starts. Notifications go out in order, so every
   * one the case's own act queued has run by then.
   */
  async function sentinelClearRead(queryClient: QueryClient): Promise<void> {
    await storeStatusError(queryClient, SENTINEL_HOST_ID);
    const sentinelReads = recordStatusFetches(queryClient, SENTINEL_HOST_ID);
    act(() => {
      appHostDoorObserver(SENTINEL_HOST_ID).refused(NOBODY_SIGNED_IN_REFUSAL);
    });
    act(() => {
      onTestFinished(appHostDoorObserver(SENTINEL_HOST_ID).admitted());
    });
    await waitFor(() => expect(sentinelReads()).toBe(1));
  }

  /** A second Settings scope surface, as the rate-limit popover's mismatch line reads it. */
  function SecondScopeSurface(): React.ReactNode {
    useHostScope();
    return null;
  }

  /** Clients for X, A and the sentinel, and X a registered row. */
  function makeClientsWithSentinel(): void {
    harness.hostIds = [...harness.hostIds, SENTINEL_HOST_ID];
    makeClients();
    harness.xItem = registryItemForX();
    harness.observeStatus = false;
  }

  /** A demoted row of X whose first Try again read ended in the error it keeps. */
  async function demotedXAfterFailedRead(
    queryClient: QueryClient,
    refusal: typeof NOBODY_SIGNED_IN_REFUSAL | typeof HOST_CLAIMED_REFUSAL,
  ): Promise<void> {
    makeClients();
    harness.xItem = registryItemForX();
    harness.observeStatus = false;
    act(() => {
      carryViewedHostIntoSettingsScope(X.hostId);
      appHostDoorObserver(X.hostId).refused(refusal);
    });
    const read = await pressTryAgainOnDemotedX(queryClient);
    act(() => {
      read.reject(lostConnection());
    });
    await statusReadFailed(queryClient);
    expect(shownFromRow()).toBe("row");
    expect(harness.statusCalls["host-x"]).toBe(1);
  }

  it("reads a computer's status once when an admitted open clears its nobody-signed-in state with no Settings page open, and Settings opened afterwards shows its page", async () => {
    const queryClient = newQueryClient();
    makeClientsWithSentinel();
    mountDoorClearStatusRead(queryClient);
    act(() => {
      appHostDoorObserver(X.hostId).refused(NOBODY_SIGNED_IN_REFUSAL);
    });
    await seedStatusError(queryClient);
    const answer = Promise.withResolvers<EnvironmentStatusResponseV14>();
    harness.statusRead = answer;
    const fetches = recordStatusFetches(queryClient, X.hostId);

    act(() => {
      onTestFinished(appHostDoorObserver(X.hostId).admitted());
    });
    expect(hostDoorStateFor(X.hostId)).toBeNull();
    await waitFor(() => expect(harness.statusCalls["host-x"]).toBe(1));
    act(() => {
      answer.resolve(environmentStatusFixture({}));
    });
    await waitFor(() =>
      expect(xStatusState(queryClient)?.status).toBe("success"),
    );
    act(() => carryViewedHostIntoSettingsScope(X.hostId));
    renderPage(queryClient);

    expect(shownFromRow()).toBe("placed");
    expect(fetches()).toBe(1);
  });

  it("reads X's status once when an admitted open clears its state while Settings shows X from its row, and leaves the row view once that read answers", async () => {
    const queryClient = newQueryClient();
    harness.hostIds = [...harness.hostIds, SENTINEL_HOST_ID];
    mountDoorClearStatusRead(queryClient);
    await demotedXAfterFailedRead(queryClient, NOBODY_SIGNED_IN_REFUSAL);
    const answer = Promise.withResolvers<EnvironmentStatusResponseV14>();
    harness.statusRead = answer;
    const fetches = recordStatusFetches(queryClient, X.hostId);

    act(() => {
      onTestFinished(appHostDoorObserver(X.hostId).admitted());
    });
    await waitFor(() => expect(harness.statusCalls["host-x"]).toBe(2));
    act(() => {
      answer.resolve(environmentStatusFixture({}));
    });

    await waitFor(() =>
      expect(xStatusState(queryClient)?.status).toBe("success"),
    );
    expect(shownFromRow()).toBe("placed");
    expect(fetches()).toBe(1);
  });

  it("starts no status read when Settings' host page and a second scope surface open over X's stored error with no clear, across an unmount and a remount of the page", async () => {
    mountAuthorityForX();
    const queryClient = newQueryClient();
    makeClientsWithSentinel();
    await seedStatusError(queryClient);
    mountDoorClearStatusRead(queryClient);
    const fetches = recordStatusFetches(queryClient, X.hostId);
    act(() => carryViewedHostIntoSettingsScope(X.hostId));
    harness.showPanel = true;

    const page = renderPage(queryClient);
    render(
      <QueryClientProvider client={queryClient}>
        <SecondScopeSurface />
      </QueryClientProvider>,
    );
    expect(fetches()).toBe(0);
    expect(shownFromRow()).toBe("row");
    page.unmount();
    renderPage(queryClient);
    await sentinelClearRead(queryClient);

    expect(fetches()).toBe(0);
    expect(harness.statusCalls["host-x"]).toBe(0);
    expect(shownFromRow()).toBe("row");
  });

  it("starts no status read when the person's sign-out clears every computer's door state, their statuses in error", async () => {
    const queryClient = newQueryClient();
    makeClientsWithSentinel();
    mountDoorClearStatusRead(queryClient);
    await seedStatusError(queryClient);
    await storeStatusError(queryClient, "host-a");
    act(() => {
      appHostDoorObserver(X.hostId).refused(NOBODY_SIGNED_IN_REFUSAL);
      appHostDoorObserver("host-a").refused(HOST_CLAIMED_REFUSAL);
    });
    const xReads = recordStatusFetches(queryClient, X.hostId);
    const aReads = recordStatusFetches(queryClient, "host-a");
    const signedIn = useAuthStore.getState();
    onTestFinished(() => {
      useAuthStore.setState(signedIn);
    });

    act(() => {
      useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    });
    expect(hostDoorStateFor(X.hostId)).toBeNull();
    expect(hostDoorStateFor("host-a")).toBeNull();
    await sentinelClearRead(queryClient);

    expect(xReads()).toBe(0);
    expect(aReads()).toBe(0);
    expect(harness.statusCalls["host-x"]).toBe(0);
  });

  it("starts no status read when X's nobody-signed-in state is replaced by another refusal", async () => {
    const queryClient = newQueryClient();
    makeClientsWithSentinel();
    mountDoorClearStatusRead(queryClient);
    await seedStatusError(queryClient);
    act(() => {
      appHostDoorObserver(X.hostId).refused(NOBODY_SIGNED_IN_REFUSAL);
    });
    const fetches = recordStatusFetches(queryClient, X.hostId);

    act(() => {
      appHostDoorObserver(X.hostId).refused(MEMBERSHIP_REMOVED_REFUSAL);
    });
    expect(hostDoorStateFor(X.hostId)?.kind).toBe("membership-removed");
    await sentinelClearRead(queryClient);

    expect(fetches()).toBe(0);
    expect(harness.statusCalls["host-x"]).toBe(0);
  });

  it("reads X's status again after an admission that lands while a status read sent before it is in flight, and leaves the row view on the new read's answer", async () => {
    const queryClient = newQueryClient();
    harness.hostIds = [...harness.hostIds, SENTINEL_HOST_ID];
    mountDoorClearStatusRead(queryClient);
    await demotedXAfterFailedRead(queryClient, NOBODY_SIGNED_IN_REFUSAL);
    const before = Promise.withResolvers<EnvironmentStatusResponseV14>();
    harness.statusRead = before;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(harness.statusCalls["host-x"]).toBe(2));
    expect(xStatusState(queryClient)?.fetchStatus).toBe("fetching");
    expect(shownFromRow()).toBe("row");
    const answer = Promise.withResolvers<EnvironmentStatusResponseV14>();
    harness.statusRead = answer;

    act(() => {
      onTestFinished(appHostDoorObserver(X.hostId).admitted());
    });
    // The read that decides the page is one sent after the admission.
    await waitFor(() => expect(harness.statusCalls["host-x"]).toBe(3));
    act(() => {
      before.reject(lostConnection());
    });
    expect(xStatusState(queryClient)?.fetchStatus).toBe("fetching");
    act(() => {
      answer.resolve(environmentStatusFixture({}));
    });

    await waitFor(() =>
      expect(xStatusState(queryClient)?.status).toBe("success"),
    );
    expect(shownFromRow()).toBe("placed");
    expect(harness.statusCalls["host-x"]).toBe(3);
  });

  it("reads X's status again after an admission that lands while X's first status read is still pending, and leaves the row view on the new read's answer", async () => {
    const queryClient = newQueryClient();
    harness.hostIds = [...harness.hostIds, SENTINEL_HOST_ID];
    makeClients();
    harness.xItem = registryItemForX();
    harness.observeStatus = false;
    mountDoorClearStatusRead(queryClient);
    act(() => {
      carryViewedHostIntoSettingsScope(X.hostId);
      appHostDoorObserver(X.hostId).refused(NOBODY_SIGNED_IN_REFUSAL);
    });
    const first = await pressTryAgainOnDemotedX(queryClient);
    expect(xStatusState(queryClient)?.status).toBe("pending");
    expect(xStatusState(queryClient)?.fetchStatus).toBe("fetching");
    const answer = Promise.withResolvers<EnvironmentStatusResponseV14>();
    harness.statusRead = answer;

    act(() => {
      onTestFinished(appHostDoorObserver(X.hostId).admitted());
    });
    // The read that decides the page is one sent after the admission.
    await waitFor(() => expect(harness.statusCalls["host-x"]).toBe(2));
    act(() => {
      first.reject(lostConnection());
    });
    expect(xStatusState(queryClient)?.fetchStatus).toBe("fetching");
    act(() => {
      answer.resolve(environmentStatusFixture({}));
    });

    await waitFor(() =>
      expect(xStatusState(queryClient)?.status).toBe("success"),
    );
    expect(shownFromRow()).toBe("placed");
    expect(harness.statusCalls["host-x"]).toBe(2);
  });

  it.each([
    { read: "a pending first read", storedError: false },
    { read: "an errored read's refetch", storedError: true },
  ] as const)(
    "reads X's status again while the window is hidden when an admission lands on $read whose retry is paused for focus, and the paused retry never sends",
    async ({ storedError }) => {
      // Production's query client: a plain request error gets one retry, and
      // a retry waits for the window's focus.
      const queryClient = createAppQueryClient();
      harness.hostIds = [...harness.hostIds, SENTINEL_HOST_ID];
      makeClients();
      harness.xItem = registryItemForX();
      harness.observeStatus = false;
      mountDoorClearStatusRead(queryClient);
      if (storedError) {
        // A refetch keeps `error` only over an earlier answer: with no data
        // the query goes back to `pending` when it fetches.
        queryClient.setQueryData(
          statusKeyOf(X.hostId),
          environmentStatusFixture({}),
        );
        await queryClient
          .fetchQuery({
            queryKey: statusKeyOf(X.hostId),
            queryFn: ({ signal }) =>
              harness.clients["host-x"].requestWithSignal(
                "environment.status",
                {},
                signal,
              ),
            retry: false,
            staleTime: 0,
          })
          .catch(() => undefined);
        expect(xStatusState(queryClient)?.status).toBe("error");
        harness.statusCalls["host-x"] = 0;
      }
      act(() => {
        carryViewedHostIntoSettingsScope(X.hostId);
        appHostDoorObserver(X.hostId).refused(NOBODY_SIGNED_IN_REFUSAL);
      });
      const first = await pressTryAgainOnDemotedX(queryClient);
      const statusKey = statusKeyOf(X.hostId);
      const statusQuery = () =>
        queryClient.getQueryCache().find({ queryKey: statusKey, exact: true });
      const fetchesStarted = { count: 0 };
      onTestFinished(
        queryClient.getQueryCache().subscribe((event) => {
          if (
            event.type === "updated" &&
            event.action.type === "fetch" &&
            event.query === statusQuery()
          )
            fetchesStarted.count += 1;
        }),
      );
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      focusManager.setFocused(false);
      onTestFinished(() => {
        focusManager.setFocused(undefined);
      });

      // The first attempt fails; its retry waits out its delay, then waits
      // for focus.
      act(() => {
        first.reject(new Error("status read refused"));
      });
      while (statusQuery()?.state.fetchStatus !== "paused") {
        await act(async () => {
          await vi.advanceTimersToNextTimerAsync();
        });
      }
      expect(statusQuery()?.state.status).toBe(
        storedError ? "error" : "pending",
      );
      expect(harness.statusCalls["host-x"]).toBe(1);
      const answer = Promise.withResolvers<EnvironmentStatusResponseV14>();
      harness.statusRead = answer;
      // Registered after the window's listener, so it runs after it.
      const heard = Promise.withResolvers<void>();
      onTestFinished(
        subscribeDoorStateClearedByAdmission((hostId) => {
          if (hostId === X.hostId) heard.resolve();
        }),
      );

      await act(async () => {
        onTestFinished(appHostDoorObserver(X.hostId).admitted());
        await heard.promise;
      });
      expect(fetchesStarted.count).toBe(1);
      while (harness.statusCalls["host-x"] !== 2) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
      }
      await act(async () => {
        answer.resolve(environmentStatusFixture({}));
        await answer.promise;
      });

      expect(statusQuery()?.state.status).toBe("success");
      expect(shownFromRow()).toBe("placed");
      act(() => {
        focusManager.setFocused(true);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(harness.statusCalls["host-x"]).toBe(2);
      expect(fetchesStarted.count).toBe(1);
    },
  );

  it("starts no status read when X is refused again after an admission and before the admission's notice runs", async () => {
    const queryClient = newQueryClient();
    makeClientsWithSentinel();
    mountDoorClearStatusRead(queryClient);
    await seedStatusError(queryClient);
    act(() => {
      appHostDoorObserver(X.hostId).refused(NOBODY_SIGNED_IN_REFUSAL);
    });
    const fetches = recordStatusFetches(queryClient, X.hostId);

    act(() => {
      const release = appHostDoorObserver(X.hostId).admitted();
      release();
      appHostDoorObserver(X.hostId).refused(NOBODY_SIGNED_IN_REFUSAL);
    });
    expect(hostDoorStateFor(X.hostId)?.kind).toBe("nobody-signed-in");
    await sentinelClearRead(queryClient);

    expect(fetches()).toBe(0);
    expect(harness.statusCalls["host-x"]).toBe(0);
  });

  it("starts no status read when an admission clears X's keys-unavailable state over its stored status error", async () => {
    const queryClient = newQueryClient();
    makeClientsWithSentinel();
    mountDoorClearStatusRead(queryClient);
    await seedStatusError(queryClient);
    act(() => {
      appHostDoorObserver(X.hostId).refused({
        ...HOST_CLAIMED_REFUSAL,
        doorReason: "keys_unavailable",
      });
    });
    expect(hostDoorStateFor(X.hostId)?.kind).toBe("keys-unavailable");
    const fetches = recordStatusFetches(queryClient, X.hostId);

    act(() => {
      onTestFinished(appHostDoorObserver(X.hostId).admitted());
    });
    expect(hostDoorStateFor(X.hostId)).toBeNull();
    await sentinelClearRead(queryClient);

    expect(fetches()).toBe(0);
    expect(harness.statusCalls["host-x"]).toBe(0);
  });

  // A control: the read is started once, from the window's one listener, so
  // no surface's count could change it; it pins that surfaces add none.
  it("control: sends one status request when two Settings surfaces are open at X's clear", async () => {
    const queryClient = newQueryClient();
    harness.hostIds = [...harness.hostIds, SENTINEL_HOST_ID];
    mountDoorClearStatusRead(queryClient);
    await demotedXAfterFailedRead(queryClient, NOBODY_SIGNED_IN_REFUSAL);
    render(
      <QueryClientProvider client={queryClient}>
        <SecondScopeSurface />
      </QueryClientProvider>,
    );
    const fetches = recordStatusFetches(queryClient, X.hostId);

    act(() => {
      onTestFinished(appHostDoorObserver(X.hostId).admitted());
    });
    await waitFor(() => expect(fetches()).toBe(1));
    await sentinelClearRead(queryClient);

    expect(fetches()).toBe(1);
    expect(harness.statusCalls["host-x"]).toBe(2);
  });

  it("starts no status read when an admitted open clears X's state while its status query holds an answer", async () => {
    const queryClient = newQueryClient();
    makeClientsWithSentinel();
    mountDoorClearStatusRead(queryClient);
    queryClient.setQueryData(
      statusKeyOf(X.hostId),
      environmentStatusFixture({}),
    );
    act(() => {
      appHostDoorObserver(X.hostId).refused(NOBODY_SIGNED_IN_REFUSAL);
    });
    const fetches = recordStatusFetches(queryClient, X.hostId);

    act(() => {
      onTestFinished(appHostDoorObserver(X.hostId).admitted());
    });
    expect(hostDoorStateFor(X.hostId)).toBeNull();
    await sentinelClearRead(queryClient);

    expect(fetches()).toBe(0);
    expect(harness.statusCalls["host-x"] ?? 0).toBe(0);
  });

  it("keeps the Overview's Try again pressable, spinning, while its status read is in flight, and a second press joins that read", async () => {
    const queryClient = newQueryClient();
    makeClients();
    harness.xItem = registryItemForX();
    harness.showPanel = true;
    harness.standInNotices = false;
    harness.observeStatus = false;
    act(() => {
      carryViewedHostIntoSettingsScope(X.hostId);
      appHostDoorObserver(X.hostId).refused(NOBODY_SIGNED_IN_REFUSAL);
    });
    const read = Promise.withResolvers<EnvironmentStatusResponseV14>();
    harness.statusRead = read;
    renderPage(queryClient);
    const retry = () => screen.getByTestId("host-overview-offline-retry");
    fireEvent.click(await screen.findByTestId("host-overview-offline-retry"));
    await waitFor(() => expect(harness.statusCalls["host-x"]).toBe(1));
    await screen.findByTestId("host-overview-offline-retry-pending");

    expect(retry().hasAttribute("disabled")).toBe(false);
    // The spinner is no part of the button's name.
    expect(screen.getByRole("button", { name: "Try again" })).toBe(retry());
    expect(retry().getAttribute("aria-busy")).toBe("true");
    const pressed = vi.spyOn(queryClient, "fetchQuery");
    const fetches = recordStatusFetches(queryClient, X.hostId);
    act(() => {
      fireEvent.click(retry());
    });

    // The press reached the read and started no fetch beside it. A fetch is
    // counted as it starts; the host counts its request only later.
    expect(pressed).toHaveBeenCalledTimes(1);
    expect(fetches()).toBe(0);
    expect(
      screen.getByTestId("host-overview-offline-retry-pending"),
    ).toBeTruthy();
    act(() => {
      read.reject(new Error("status read refused"));
    });

    await waitFor(() =>
      expect(
        screen.queryByTestId("host-overview-offline-retry-pending"),
      ).toBeNull(),
    );
    expect(retry().getAttribute("aria-busy")).not.toBe("true");
    expect(harness.statusCalls["host-x"]).toBe(1);
  });

  it("closes A's removal confirmation before the real panel removes refused X", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    makeClients();
    act(() => refuseXForGood());
    harness.currentClient = null;
    const hostAMessenger = harness.messengers["host-a"];
    const hostXMessenger = harness.messengers["host-x"];
    hostAMessenger.calls.length = 0;
    hostXMessenger.calls.length = 0;
    harness.personalMembershipHostIds = ["host-a", "host-x"];
    harness.activeHostId = "ambient";
    harness.showPanel = true;
    harness.observeStatus = false;
    useSettingsHostScopeStore.getState().selectHost(PERSONAL_PICK, {
      hostId: "host-a",
      name: "Host A",
    });
    renderPage(queryClient);

    await screen.findByRole("button", { name: "More actions for Host A" });
    openHeaderMenu("Host A");
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Remove from account…" }),
    );
    expect(
      await screen.findByTestId("confirm-destructive-dialog"),
    ).not.toBeNull();
    expect(hostXMessenger.calls).toEqual([]);

    act(() => carryViewedHostIntoSettingsScope(X.hostId));
    await waitFor(() => {
      expectNamesHostX();
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
      expect(
        screen.getByTestId("host-overview-offline-notice").textContent,
      ).toContain("Host X");
    });
    expect(hostXMessenger.calls).toEqual([]);
    hostAMessenger.calls.length = 0;
    hostXMessenger.calls.length = 0;
    openHeaderMenu("Host X");
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Remove from account…" }),
    );
    const xDialog = await screen.findByTestId("confirm-destructive-dialog");
    fireEvent.click(
      within(xDialog).getByRole("button", { name: "Remove from account" }),
    );

    await waitFor(() => expect(harness.accountRemovals).toEqual(["host-x"]));
    expect(hostAMessenger.calls).toEqual([]);
    expect(hostXMessenger.calls).toEqual([]);
    const finishDeregister = harness.finishDeregister;
    if (finishDeregister === null)
      throw new Error("Deregistration request did not start");
    act(() => finishDeregister());
    await waitFor(() =>
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull(),
    );
  });

  it("writes refused X's auto-update choice to the account and sends no host a request", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    makeClients();
    harness.xItem = registryItemForX();
    harness.showPanel = true;
    harness.observeStatus = false;
    act(() => {
      carryViewedHostIntoSettingsScope(X.hostId);
      refuseXForGood();
    });
    const hostAMessenger = harness.messengers["host-a"];
    const hostXMessenger = harness.messengers["host-x"];
    hostAMessenger.calls.length = 0;
    hostXMessenger.calls.length = 0;
    renderPage(queryClient);

    await selectHostOverviewTab("updates");
    fireEvent.click(await screen.findByTestId("host-auto-update-host-x"));

    await waitFor(() =>
      expect(harness.policyWrites).toEqual([
        {
          hostId: "host-x",
          input: {
            updatePolicy: "auto",
            desiredVersion: undefined,
            force: undefined,
          },
        },
      ]),
    );
    expect(hostAMessenger.calls).toEqual([]);
    expect(hostXMessenger.calls).toEqual([]);
  });

  it("withholds LocalRecoveryDangerZone while a named entry waits and keeps it for an empty account", async () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    makeClients();
    harness.management = makeInstalledManagement();
    harness.showPanel = true;
    harness.observeStatus = false;
    act(() => carryViewedHostIntoSettingsScope(X.hostId));
    renderPage(queryClient);

    expect(screen.queryByTestId("settings-remove-traycer")).toBeNull();
    cleanup();
    resetState();
    harness.hostIds = [];
    harness.activeHostId = null;
    harness.personalMembershipHostIds = [];
    harness.management = makeInstalledManagement();
    harness.showPanel = true;
    renderPage(queryClient);

    expect(await screen.findByTestId("settings-remove-traycer")).not.toBeNull();
  });

  it("reads Reported reachable, not Online, for this running computer shown from its row", () => {
    harness.xIsLocalMachine = true;
    harness.xService = localService("running");
    const queryClient = newQueryClient();
    makeClients();
    act(() => {
      carryViewedHostIntoSettingsScope(X.hostId);
      refuseXForGood();
    });
    renderShownPanel(queryClient);

    expect(shownFromRow()).toBe("row");
    expect(healthLabel()).toBe("Reported reachable");
  });

  it("keeps Update required and Update host for a refused computer whose lease is incompatible", async () => {
    harness.xIsLocalMachine = true;
    harness.xService = localService("running");
    mountAuthorityForX().reportIncompatible(X.hostId, {
      code: "PROTOCOL_MAJOR_MISMATCH",
      hostVersion: "1.1.4",
      minSupportedVersion: "1.2.0",
      clientCompatibility: null,
    });
    const queryClient = newQueryClient();
    makeClients();
    await seedStatusError(queryClient);
    act(() => carryViewedHostIntoSettingsScope(X.hostId));
    renderShownPanel(queryClient);

    expect(shownFromRow()).toBe("row");
    expect(healthLabel()).toBe("Update required");
    const facts = screen.getByTestId("host-identity-fact-line");
    expect(facts.textContent).toContain(HOST_UPDATE_REQUIRED_DETAIL);
    expect(within(facts).getByTestId("host-scope-update-host")).not.toBeNull();
  });

  it("reads Update required for a computer whose door says it is older than this app", () => {
    const queryClient = newQueryClient();
    makeClients();
    act(() => {
      carryViewedHostIntoSettingsScope(X.hostId);
      markXOlderHost();
    });
    renderShownPanel(queryClient);

    expect(shownFromRow()).toBe("row");
    expect(healthLabel()).toBe("Update required");
    expect(screen.getByTestId("host-identity-fact-line").textContent).toContain(
      HOST_UPDATE_REQUIRED_DETAIL,
    );
  });

  it("keeps Offline for an older computer whose account says it is offline", () => {
    harness.xItem = xRegistryItem("offline");
    const queryClient = newQueryClient();
    makeClients();
    act(() => {
      carryViewedHostIntoSettingsScope(X.hostId);
      markXOlderHost();
    });
    renderShownPanel(queryClient);

    expect(shownFromRow()).toBe("row");
    expect(healthLabel()).toBe("Offline");
  });

  it.each([
    { service: "stopped", label: "Stopped" },
    { service: "not-installed", label: "Not installed" },
  ] as const)(
    "keeps $label for this computer, refused, while its service is $service",
    ({ service, label }) => {
      harness.xIsLocalMachine = true;
      harness.xService = localService(service);
      const queryClient = newQueryClient();
      makeClients();
      act(() => {
        carryViewedHostIntoSettingsScope(X.hostId);
        refuseXForGood();
      });
      renderShownPanel(queryClient);

      expect(shownFromRow()).toBe("row");
      expect(healthLabel()).toBe(label);
    },
  );

  it("reads Reported reachable, not Online, when a remote ready lease's status read was refused", async () => {
    mountAuthorityForX();
    const queryClient = newQueryClient();
    makeClients();
    await seedStatusError(queryClient);
    act(() => carryViewedHostIntoSettingsScope(X.hostId));
    renderShownPanel(queryClient);

    expect(shownFromRow()).toBe("row");
    expect(healthLabel()).toBe("Reported reachable");
  });

  it("reads Reported reachable for a refused remote computer whose registry uplink is up", () => {
    const queryClient = newQueryClient();
    makeClients();
    act(() => {
      carryViewedHostIntoSettingsScope(X.hostId);
      refuseXForGood();
    });
    renderShownPanel(queryClient);

    expect(shownFromRow()).toBe("row");
    expect(healthLabel()).toBe("Reported reachable");
  });

  it("reads Offline for a refused remote computer whose registry uplink is down", () => {
    mountAuthorityForX();
    harness.xItem = xRegistryItem("offline");
    const queryClient = newQueryClient();
    makeClients();
    act(() => {
      carryViewedHostIntoSettingsScope(X.hostId);
      refuseXForGood();
    });
    renderShownPanel(queryClient);

    expect(shownFromRow()).toBe("row");
    expect(healthLabel()).toBe("Offline");
  });

  it("words the identity health Update required for a needs-update computer", () => {
    const queryClient = newQueryClient();
    makeClients();
    act(() => {
      carryViewedHostIntoSettingsScope(X.hostId);
      markXOlderHost();
    });
    renderShownPanel(queryClient);

    expect(healthLabel()).toBe("Update required");
    expect(screen.queryByTestId("settings-host-switcher")).toBeNull();
  });

  it("words the identity health Offline for a refused computer whose uplink is down", () => {
    mountAuthorityForX();
    harness.xItem = xRegistryItem("offline");
    const queryClient = newQueryClient();
    makeClients();
    act(() => {
      carryViewedHostIntoSettingsScope(X.hostId);
      refuseXForGood();
    });
    renderShownPanel(queryClient);

    expect(healthLabel()).toBe("Offline");
    expect(screen.queryByTestId("settings-host-switcher")).toBeNull();
  });

  it("offers Switch account when the placed local computer refuses membership while online", () => {
    harness.xIsLocalMachine = true;
    harness.xService = localService("running");
    const queryClient = newQueryClient();
    makeClients();
    renderShownPanel(queryClient);

    expect(shownFromRow()).toBe("placed");
    expect(healthLabel()).toBe("Online");

    act(() => refuseXForGood());
    expect(shownFromRow()).toBe("placed");
    expect(screen.getByRole("button", { name: "Switch account" })).toBeTruthy();

    act(() => clearHostDoorState(X.hostId));
    expect(screen.queryByRole("button", { name: "Switch account" })).toBeNull();
  });

  it("keeps Restarting… for a demoted computer whose own health is an expected restart", () => {
    mountAuthorityForX().expectRestart(X.hostId);
    const queryClient = newQueryClient();
    makeClients();
    act(() => {
      carryViewedHostIntoSettingsScope(X.hostId);
      refuseXForGood();
    });
    renderShownPanel(queryClient);

    expect(shownFromRow()).toBe("row");
    expect(healthLabel()).toBe("Restarting…");
    expect(screen.queryByTestId("host-overview-offline-notice")).toBeNull();
    const installation = screen.getByTestId("host-overview-tab-panel-overview");
    expect(
      within(installation).getByTestId("host-scope-connecting"),
    ).not.toBeNull();
  });
});

describe("<HostSettingsPanel /> on a Personal pick that names no computer", () => {
  const NO_HOSTS_NOTICE =
    "No hosts yetInstall the Traycer host on a computer and sign in — it appears here on its own.";

  it("says there are no hosts to show, not No hosts yet, and offers no removal while the account lists a computer Personal does not name", async () => {
    // The listed computer A is not in Personal: the account is not empty.
    harness.hostIds = ["host-a"];
    harness.personalMembershipHostIds = [];
    const management = makeInstalledManagement();
    harness.management = management;
    harness.showPanel = true;
    renderPage(newQueryClient());

    expect((await screen.findByTestId("host-scope-empty")).textContent).toBe(
      CONFIGURATION_HOSTS_HIDDEN_NOTICE.title,
    );
    expect(screen.queryByTestId("settings-host-switcher")).toBeNull();
    expect(management.installedRecord).not.toHaveBeenCalled();
    expect(screen.queryByTestId("settings-remove-traycer")).toBeNull();
  });

  it("keeps No hosts yet and the install line, and offers removal, for an account with no registered computer", async () => {
    harness.hostIds = [];
    harness.activeHostId = null;
    harness.personalMembershipHostIds = [];
    harness.management = makeInstalledManagement();
    harness.showPanel = true;
    renderPage(newQueryClient());

    expect(await screen.findByTestId("settings-remove-traycer")).not.toBeNull();
    expect(screen.getByTestId("host-scope-empty").textContent).toBe(
      NO_HOSTS_NOTICE,
    );
    expect(screen.queryByTestId("settings-host-switcher")).toBeNull();
  });

  it("shows a loading status instead of an empty host notice on the first read", () => {
    harness.hostIds = [];
    harness.activeHostId = null;
    harness.personalMembershipHostIds = [];
    harness.isLoading = true;
    harness.showPanel = true;
    renderPage(newQueryClient());

    expect(
      screen.getByText("Loading hosts…").closest('[role="status"]'),
    ).not.toBeNull();
    expect(screen.queryByTestId("host-scope-empty")).toBeNull();
    expect(screen.queryByTestId("settings-host-switcher")).toBeNull();
  });

  it.each(["loading", "failed"] as const)(
    "offers removal to an empty account while the configuration's member read is %s",
    async (membershipState) => {
      harness.hostIds = [];
      harness.activeHostId = null;
      harness.personalMembershipHostIds = [];
      harness.membershipState = membershipState;
      harness.management = makeInstalledManagement();
      harness.showPanel = true;
      renderPage(newQueryClient());

      expect(
        await screen.findByTestId("settings-remove-traycer"),
      ).not.toBeNull();
    },
  );
});
