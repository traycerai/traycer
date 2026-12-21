// On a task Traycer cloud serves, with no computer, the task's host list and
// browser tabs are read from the pool: the REAL hooks over a real `HostClient`
// whose requester names the pool, a recording transport per peer behind it.
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { createHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  mountPoolSessionFixture,
  type ReadyPoolSessionFixture,
} from "@traycer-clients/shared/host-transport/remote/__tests__/ready-session-fixture";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { TaskHostRow } from "@traycer/protocol/host/task-host-summary";
import type { BrowserCatalogRecord } from "@traycer/protocol/host/browser/catalog-contracts";
import type { SimulatorCatalogRecord } from "@traycer/protocol/host/simulator/catalog-contracts";
import { useBrowserCatalogInventory } from "@/hooks/browser/use-browser-catalog-inventory";
import { useSimulatorCatalogInventory } from "@/hooks/simulator/use-simulator-catalog-inventory";
import { useTaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSurfaceHostStreamBinding } from "@/hooks/host/use-surface-host-stream-binding";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  recordStreamClientViewer,
  type StreamRuntimeBinding,
} from "@/lib/host/stream-runtime-context";

const EPIC_ID = "epic-1";
const USER_ID = "user-1";

const POOL_ROWS: readonly TaskHostRow[] = [
  {
    hostId: "host-owner",
    label: "Studio Mac",
    principal: { kind: "user", id: USER_ID },
    reach: "same_principal",
    sandboxEnd: null,
  },
];
const POOL_TABS: BrowserCatalogRecord = {
  epicId: EPIC_ID,
  hostId: "host-owner",
  sessionId: "session-1",
  inventoryRevision: 1,
  lastActivityAt: 100,
  tabs: [{ tabId: "tab-1", title: "Docs", url: "https://example.com" }],
};

vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: vi.fn(() => null),
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({
    hostId: POOL_HOST_ID,
    isReady: true,
    hasRpcEndpoint: true,
    canExecute: true,
    requestContextUserId: "user-1",
  }),
}));

let messenger: MockHostMessenger<HostRpcRegistry>;
let poolClient: HostClient<HostRpcRegistry>;
let queryClient: QueryClient;
let readyPool: ReadyPoolSessionFixture | null = null;

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  mountTestSelectionAuthority({ hosts: [], readyComputers: [], pool: "ready" });
  recordNegotiatedHostMethods(POOL_HOST_ID, [
    "epic.listTaskHosts",
    "browser.catalog.read",
  ]);
  messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-pool",
    handlers: {
      "epic.listTaskHosts": () => ({ hosts: [...POOL_ROWS] }),
      "browser.catalog.read": () => ({
        kind: "available",
        snapshot: { version: 1, records: [POOL_TABS] },
      }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === POOL_HOST_ID ? poolEntry : null),
    messenger,
    routing: {
      plan: createHostRpcTierPlan(poolEntry),
      selectedHostId: () => null,
      serving: () => ({
        servingPeer: poolEntry,
        servingPeerMethods: null,
        servingPeerEnvironmentId: null,
      }),
    },
  });
  const context = createRequestContextFixture({
    origin: "renderer",
    bearerToken: "tok-1",
    identity: { userId: USER_ID, username: "U", providerHandle: "u" },
  });
  spine.setRequestContext(context);
  poolClient = spine.createRequesterForHostId(POOL_HOST_ID);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER_ID, userName: "U", email: "u@example.com" },
      { userId: USER_ID, username: "U" },
      [],
    );
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
  readyPool?.close();
  readyPool = null;
  vi.mocked(useSurfaceHostStreamBinding).mockReturnValue(null);
  retireAllRemoteSessions();
  focusManager.setFocused(undefined);
});

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  return createElement(
    QueryClientProvider,
    { client: queryClient },
    createElement(
      EpicSessionHostClientContext.Provider,
      { value: poolClient },
      props.children,
    ),
  );
}

function hostsSentTo(method: string): string[] {
  return messenger.calls
    .filter((call) => call.method === method)
    .map((call) => call.authority.endpoint.hostId);
}

describe("a task Traycer cloud serves, with no computer", () => {
  it("lists the task's hosts from the pool, not none", async () => {
    const { result } = renderHook(() => useTaskHostsView(EPIC_ID), { wrapper });

    await waitFor(() => {
      expect(result.current).toEqual({ kind: "hosts", hosts: POOL_ROWS });
    });
    expect(new Set(hostsSentTo("epic.listTaskHosts"))).toEqual(
      new Set([POOL_HOST_ID]),
    );
  });

  it("recovers both catalog changes through the negotiated pool stream without focus or a polling read", async () => {
    focusManager.setFocused(false);
    const pool = mountPoolSessionFixture({
      authPolicy: "durable",
      autoAcknowledge: true,
      entry: poolEntry,
      userId: USER_ID,
      bearer: new MutableBearerLease("pool-token", USER_ID),
      chatSubscribeVersion: null,
    });
    readyPool = pool;
    pool.peer.setOptionalRpcMethods([
      "browser.catalog.read",
      "simulator.catalog.read",
    ]);
    pool.start();
    await vi.waitFor(() => expect(pool.transport.session.isReady()).toBe(true));
    expect(pool.currentHandshake()?.get("host.catalog.subscribe")).toEqual({
      major: 1,
      minor: 0,
    });
    const streamBinding: StreamRuntimeBinding = {
      wsStreamClient: readyPool.transport.streamClient,
      hostId: POOL_HOST_ID,
      retain: null,
    };
    recordStreamClientViewer(streamBinding.wsStreamClient, USER_ID);
    vi.mocked(useSurfaceHostStreamBinding).mockReturnValue(streamBinding);

    const releaseInitial = Promise.withResolvers<void>();
    const browserAdded = POOL_TABS;
    const simulatorAdded: SimulatorCatalogRecord = {
      epicId: EPIC_ID,
      hostId: POOL_TABS.hostId,
      sessionId: "sim-session-a",
      inventoryRevision: 1,
      lastActivityAt: 200,
      instanceKey: "iphone",
      simulatorId: "sim-a",
      name: "iPhone",
      platform: "ios",
      version: "18",
      cloneOf: null,
      drivenByAgent: false,
      idleUntil: null,
      endedReason: null,
    };
    let version = 0;
    const snapshot = async <T,>(entry: T) => {
      const atRead = version;
      if (atRead === 0) await releaseInitial.promise;
      return {
        kind: "available" as const,
        snapshot: { version: atRead, records: atRead === 1 ? [entry] : [] },
      };
    };
    messenger.setHandlers({
      "browser.catalog.read": () => snapshot(browserAdded),
      "simulator.catalog.read": () => snapshot(simulatorAdded),
    });
    const otherViewerBrowserKey = hostQueryKeys.browserCatalog(
      POOL_HOST_ID,
      EPIC_ID,
      "viewer-2",
    );
    const otherTaskSimulatorKey = hostQueryKeys.simulatorCatalog(
      POOL_HOST_ID,
      "another-task",
      USER_ID,
    );
    queryClient.setQueryData(otherViewerBrowserKey, { records: [] });
    queryClient.setQueryData(otherTaskSimulatorKey, { records: [] });

    const hook = renderHook(
      () => ({
        browser: useBrowserCatalogInventory({
          epicId: EPIC_ID,
          readerClient: poolClient,
        }),
        simulator: useSimulatorCatalogInventory({
          epicId: EPIC_ID,
          readerClient: poolClient,
        }),
      }),
      { wrapper },
    );
    await waitFor(() => {
      expect(hostsSentTo("browser.catalog.read")).toEqual([POOL_HOST_ID]);
      expect(hostsSentTo("simulator.catalog.read")).toEqual([POOL_HOST_ID]);
    });

    expect(pool.peer.subscribeFrames).toHaveLength(0);
    version = 1;
    releaseInitial.resolve();
    await waitFor(() => expect(pool.peer.subscribeFrames).toHaveLength(2));
    const hint = { kind: "invalidate", hasBinaryPayload: false };
    for (const frame of pool.peer.subscribeFrames) {
      expect(frame.json.method).toBe("host.catalog.subscribe");
      pool.sendStreamFrame(frame.streamId, hint);
      pool.sendStreamFrame(frame.streamId, hint);
    }
    await waitFor(() => {
      expect(hook.result.current.browser.records).toEqual([browserAdded]);
      expect(hook.result.current.simulator.records).toEqual([simulatorAdded]);
    });
    expect(
      queryClient.getQueryState(otherViewerBrowserKey)?.isInvalidated,
    ).toBe(false);
    expect(
      queryClient.getQueryState(otherTaskSimulatorKey)?.isInvalidated,
    ).toBe(false);

    pool.dropLive();
    version = 2;
    pool.transport.streamClient.reconnectAll("catalog-reconnect", {
      probeFirst: false,
      wakeProbe: null,
    });
    await waitFor(() => expect(pool.peer.subscribeFrames).toHaveLength(4));
    for (const frame of pool.peer.subscribeFrames.slice(2))
      pool.sendStreamFrame(frame.streamId, hint);
    await waitFor(() => {
      expect(hook.result.current.browser.records).toEqual([]);
      expect(hook.result.current.simulator.records).toEqual([]);
    });
    hook.unmount();
    queryClient.clear();
  });

  it("lists the task's browser tabs from the pool", async () => {
    const { result } = renderHook(
      () =>
        useBrowserCatalogInventory({
          epicId: EPIC_ID,
          readerClient: poolClient,
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.status).toBe("ready");
    });
    expect(result.current.records).toEqual([POOL_TABS]);
    expect(new Set(hostsSentTo("browser.catalog.read"))).toEqual(
      new Set([POOL_HOST_ID]),
    );
  });
});
