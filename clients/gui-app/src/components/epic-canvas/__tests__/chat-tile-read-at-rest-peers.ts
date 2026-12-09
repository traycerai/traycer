// The two peers a chat tile can read a chat from, as real transports: Traycer
// cloud (the pool) answers what a test hands it, the chat's computer is
// offline and refuses every frame. The REAL `HostClient` dispatches through
// `decideHostRpcDispatch`, so a call lands on the peer the routing table names
// and a refused one never leaves; each peer records what reached it.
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
import {
  RetryableTransportError,
  type IHostMessenger,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { readHostServingDecision } from "@/lib/host/serving-decision";
import type { QueryClient } from "@tanstack/react-query";
import { readAtRestState } from "./chat-tile-read-at-rest-state";

export const COMPUTER_ENTRY: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: "host-test",
  label: "Studio Mac",
};
export const COMPUTER_HOST_ID = COMPUTER_ENTRY.hostId;

type PeerHandlers = MockHandlerMap<HostRpcRegistry>;

export interface ReadAtRestPeers {
  readonly spine: HostClient<HostRpcRegistry>;
  readonly computer: MockHostMessenger<HostRpcRegistry>;
  readonly pool: MockHostMessenger<HostRpcRegistry>;
  /** The methods that reached `peer`, in order. */
  readonly methodsSentTo: (peer: "computer" | "pool") => string[];
  /** Replaces what the cloud answers. */
  readonly setPoolHandlers: (handlers: PeerHandlers) => void;
  /** Replaces what a live computer answers (it refuses every frame until set). */
  readonly setComputerHandlers: (handlers: PeerHandlers) => void;
}

/** A computer that is off: every frame to it fails the way a dropped transport does. */
function offlineHandlers(): PeerHandlers {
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

export function createReadAtRestPeers(
  queryClient: QueryClient,
): ReadAtRestPeers {
  const computer = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-computer",
    handlers: offlineHandlers(),
  });
  const pool = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-pool",
    handlers: {},
  });
  const router: IHostMessenger<HostRpcRegistry> = {
    request: (method, params, options) =>
      (options.authority.endpoint.hostId === POOL_HOST_ID
        ? pool
        : computer
      ).request(method, params, options),
    requestWithResponseTimeout: (method, params, timeoutMs, options) =>
      (options.authority.endpoint.hostId === POOL_HOST_ID
        ? pool
        : computer
      ).requestWithResponseTimeout(method, params, timeoutMs, options),
  };
  const findHostById = (hostId: string): HostDirectoryEntry | null => {
    if (hostId === COMPUTER_ENTRY.hostId) return COMPUTER_ENTRY;
    return hostId === poolEntry.hostId ? poolEntry : null;
  };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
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
  const peers: ReadAtRestPeers = {
    spine,
    computer,
    pool,
    methodsSentTo: (peer) =>
      (peer === "pool" ? pool : computer).calls.map((call) => call.method),
    setPoolHandlers: (handlers) => {
      pool.setHandlers(handlers);
    },
    setComputerHandlers: (handlers) => {
      computer.setHandlers(handlers);
    },
  };
  readAtRestState.peers = peers;
  return peers;
}
