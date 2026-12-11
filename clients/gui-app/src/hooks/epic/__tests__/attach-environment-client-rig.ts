import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  createHostRpcTierPlan,
  NO_SERVING_PEER_DECISION,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

export const COMPUTER_HOST_ID = "host-computer";
/** An id that is not the pool's, which the directory resolves to the pool's row. */
export const CLOUD_ALIAS_HOST_ID = "host-cloud-alias";

const computerEntry: HostDirectoryEntry = {
  hostId: COMPUTER_HOST_ID,
  label: "Studio Mac",
  kind: "local",
  websocketUrl: `ws://127.0.0.1:0/${COMPUTER_HOST_ID}`,
  version: "0.0.0-mock",
  transportDialability: "dialable",
};

export interface AttachClientRig {
  /** Traycer cloud's own client: the attach client of a task the cloud serves. */
  readonly poolClient: HostClient<HostRpcRegistry>;
  /** A person's computer's client. */
  readonly computerClient: HostClient<HostRpcRegistry>;
  /** A requester that is not the pool's by id but dispatches to the pool's row. */
  readonly cloudAliasClient: HostClient<HostRpcRegistry>;
  /** The methods that reached the transport, in order. */
  readonly frames: string[];
  /** What the computer answers `epic.attachEnvironment` with. */
  readonly prepareAnswer: {
    current: () => Promise<{ readonly prepared: true }>;
  };
  readonly dispose: () => void;
}

/**
 * Real routing over a recording transport: only `epic.attachEnvironment`
 * is served, and a refusal made before sending leaves no frame.
 */
export function createAttachClientRig(
  onFrame: (method: string) => void,
): AttachClientRig {
  const frames: string[] = [];
  const prepareAnswer: AttachClientRig["prepareAnswer"] = {
    current: () => Promise.resolve({ prepared: true }),
  };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-attach-rig",
    handlers: {
      "epic.attachEnvironment": () => {
        frames.push("epic.attachEnvironment");
        onFrame("epic.attachEnvironment");
        return prepareAnswer.current();
      },
    },
  });
  const hostClient = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) => {
      if (hostId === POOL_HOST_ID || hostId === CLOUD_ALIAS_HOST_ID) {
        return poolEntry;
      }
      return hostId === COMPUTER_HOST_ID ? computerEntry : null;
    },
    routing: {
      plan: createHostRpcTierPlan(poolEntry),
      selectedHostId: () => null,
      serving: () => NO_SERVING_PEER_DECISION,
    },
    messenger,
  });
  hostClient.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "person-bearer",
    }),
  );
  return {
    frames,
    prepareAnswer,
    poolClient: hostClient.createRequesterForHostId(POOL_HOST_ID),
    computerClient: hostClient.createRequesterForHostId(COMPUTER_HOST_ID),
    cloudAliasClient: hostClient.createRequesterForHostId(CLOUD_ALIAS_HOST_ID),
    dispose: () => hostClient.dispose(),
  };
}
