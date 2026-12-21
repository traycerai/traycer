// On a task Traycer cloud serves, with no computer, the task's host list and
// browser tabs are read from the pool: the REAL hooks over a real `HostClient`
// whose requester names the pool, a recording transport per peer behind it.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { createHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { TaskHostRow } from "@traycer/protocol/host/task-host-summary";
import type { BrowserCatalogRecord } from "@traycer/protocol/host/browser/catalog-contracts";
import { useBrowserCatalogInventory } from "@/hooks/browser/use-browser-catalog-inventory";
import { useTaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";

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
  useSurfaceHostStreamBinding: () => null,
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({
    hostId: "traycer-pool",
    isReady: true,
    hasRpcEndpoint: true,
    canExecute: true,
    requestContextUserId: "user-1",
  }),
}));

let messenger: MockHostMessenger<HostRpcRegistry>;
let poolClient: HostClient<HostRpcRegistry>;
let queryClient: QueryClient;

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
