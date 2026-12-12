// A computer and Traycer cloud (the pool) as real transports behind one REAL
// `HostClient`: dispatch goes through `decideHostRpcDispatch`, so a call lands
// on the peer the routing table names and a refused one never leaves. Each
// peer is a recording `MockHostMessenger`, so a test reads which peer a call
// reached.
import type { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { createHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  RetryableTransportError,
  type IHostMessenger,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { readHostServingDecision } from "@/lib/host/serving-decision";

export interface TwoPeerHostClient {
  readonly spine: HostClient<HostRpcRegistry>;
  readonly computer: MockHostMessenger<HostRpcRegistry>;
  readonly pool: MockHostMessenger<HostRpcRegistry>;
  /** The methods that reached `peer`, in order. */
  readonly methodsSentTo: (peer: "computer" | "pool") => string[];
}

/** A computer that is off: every frame to it fails the way a dropped transport does. */
export function offlineComputerHandlers(): MockHandlerMap<HostRpcRegistry> {
  const refuse = (method: string) => (): never => {
    throw new RetryableTransportError({
      replaySafetyFromKey: false,
      code: "RPC_ERROR",
      message: "The computer is offline.",
      requestId: "req-offline",
      method,
      fatalDetails: null,
    });
  };
  return Object.fromEntries(
    Object.keys(hostRpcRegistry).map((method) => [method, refuse(method)]),
  );
}

export function createTwoPeerHostClient(input: {
  readonly queryClient: QueryClient;
  readonly computer: HostDirectoryEntry;
  readonly computerHandlers: MockHandlerMap<HostRpcRegistry>;
  readonly poolHandlers: MockHandlerMap<HostRpcRegistry>;
}): TwoPeerHostClient {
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
    if (hostId === input.computer.hostId) return input.computer;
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
  return {
    spine,
    computer,
    pool,
    methodsSentTo: (peer) =>
      (peer === "pool" ? pool : computer).calls.map((call) => call.method),
  };
}
