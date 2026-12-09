// The two servers a task can be on, as real transports: computer "A" and
// Traycer cloud (the pool). The REAL `HostClient` dispatches through
// `decideHostRpcDispatch`, so a call lands on the peer the routing table
// names; each peer is a recording `MockHostMessenger` that answers in its own
// words, so a read shows who it hit.
import type { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { createHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { IHostMessenger } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { readHostServingDecision } from "@/lib/host/serving-decision";
import { taskHostState } from "./task-host-state";

export const COMPUTER_A: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: "host-a",
  label: "Studio Mac",
};

export interface TaskHostPeers {
  /** The methods that reached `peer`, in order. */
  readonly methodsSentTo: (peer: "computer" | "pool") => string[];
}

export function startTaskHostPeers(input: {
  readonly queryClient: QueryClient;
  readonly computerHandlers: MockHandlerMap<HostRpcRegistry>;
  readonly poolHandlers: MockHandlerMap<HostRpcRegistry>;
}): TaskHostPeers {
  const computer = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-computer",
    handlers: input.computerHandlers,
  });
  const pool = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-pool",
    handlers: input.poolHandlers,
  });
  const peerOf = (hostId: string) =>
    hostId === POOL_HOST_ID ? pool : computer;
  const router: IHostMessenger<HostRpcRegistry> = {
    request: (method, params, options) =>
      peerOf(options.authority.endpoint.hostId).request(
        method,
        params,
        options,
      ),
    requestWithResponseTimeout: (method, params, timeoutMs, options) =>
      peerOf(options.authority.endpoint.hostId).requestWithResponseTimeout(
        method,
        params,
        timeoutMs,
        options,
      ),
  };
  const findHostById = (hostId: string): HostDirectoryEntry | null => {
    if (hostId === COMPUTER_A.hostId) return COMPUTER_A;
    return hostId === poolEntry.hostId ? poolEntry : null;
  };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(input.queryClient),
    findHostById,
    messenger: router,
    routing: {
      plan: createHostRpcTierPlan(poolEntry),
      selectedHostId: () => null,
      serving: () => readHostServingDecision(findHostById),
    },
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  taskHostState.spine = spine;
  return {
    methodsSentTo: (peer) =>
      (peer === "pool" ? pool : computer).calls.map((call) => call.method),
  };
}
