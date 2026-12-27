// An app whose serving peer is Traycer cloud or one computer, for the Settings
// pages that read an account-wide or addressed-peer method. The REAL spine
// dispatches through `decideHostRpcDispatch`; one recording messenger holds a
// call per peer (`authority.endpoint.hostId`), and each peer's handshake is its
// negotiated manifest. The caller's test file supplies the `vi.mock`s that
// stand in for the runtime binding (`bindingMock`).
import { QueryClient } from "@tanstack/react-query";
import { vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  createHostRpcTierPlan,
  isTeamComputer,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { readHostServingDecision } from "@/lib/host/serving-decision";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

import { bindingMock } from "./account-wide-peer-binding";
export {
  bindingMock,
  resetAccountWidePeerBinding as resetAccountWidePeerFixture,
  runtimeBinding,
} from "./account-wide-peer-binding";

export const COMPUTER_HOST_ID = mockLocalHostEntry.hostId;
export { POOL_HOST_ID };

const FIRST: SchemaVersion = { major: 1, minor: 0 };

/** A peer's handshake: each listed method at `version`, else 1.0. */
export function manifestOf(
  methods: readonly string[],
  versions: Readonly<Record<string, SchemaVersion>>,
): Record<string, SchemaVersion> {
  return Object.fromEntries(
    methods.map((method) => [method, versions[method] ?? FIRST]),
  );
}

export interface AccountWidePeerOptions {
  /** The computer that serves the app, or `null` when only Traycer cloud does. */
  readonly computerServes: boolean;
  readonly computerManifest: Record<string, SchemaVersion> | null;
  readonly poolManifest: Record<string, SchemaVersion>;
  /** Other computers a window may move to during an identity-change case. */
  readonly additionalComputers?: ReadonlyArray<{
    readonly hostId: string;
    readonly entry?: HostDirectoryEntry;
    readonly manifest: Record<string, SchemaVersion>;
  }>;
  readonly handlers: ConstructorParameters<
    typeof MockHostMessenger<HostRpcRegistry>
  >[0]["handlers"];
}

export interface AccountWidePeers {
  readonly queryClient: QueryClient;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  /** The host id of each call of `method`, in order. */
  readonly sentTo: (method: string) => string[];
  /**
   * How many times `method` was asked of the spine, before routing: a call the
   * router refuses never reaches the messenger, so `sentTo` cannot see it.
   */
  readonly askedFor: (method: string) => number;
  /** Every method sent, to any peer. */
  readonly sentMethods: () => string[];
}

export function mountAccountWidePeers(
  options: AccountWidePeerOptions,
): AccountWidePeers {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  mountTestSelectionAuthority({
    hosts: [
      ...(options.computerServes
        ? [
            {
              hostId: COMPUTER_HOST_ID,
              kind: "local" as const,
              teamOwned: false,
              route: "relay" as const,
            },
          ]
        : []),
      ...(options.additionalComputers ?? []).map(({ hostId, entry }) => ({
        hostId,
        kind: "remote" as const,
        teamOwned: entry !== undefined && isTeamComputer(entry),
        route: "relay" as const,
      })),
    ],
    readyComputers: [
      ...(options.computerServes ? [COMPUTER_HOST_ID] : []),
      ...(options.additionalComputers ?? []).map(({ hostId }) => hostId),
    ],
    pool: "ready",
  });
  const plan = createHostRpcTierPlan(poolEntry);
  const findHostById = (hostId: string): HostDirectoryEntry | null => {
    if (hostId === COMPUTER_HOST_ID) return mockLocalHostEntry;
    const other = options.additionalComputers?.find(
      (host) => host.hostId === hostId,
    );
    if (other) return other.entry ?? { ...mockLocalHostEntry, hostId };
    return hostId === poolEntry.hostId ? poolEntry : null;
  };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "account-wide-peer",
    handlers: options.handlers,
  });
  // Dispatch reads the serving decision through the live directory, as the
  // runtime's routing port does.
  const spine: HostClient<HostRpcRegistry> = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById,
    messenger,
    routing: {
      plan,
      selectedHostId: () => null,
      serving: () => readHostServingDecision(findHostById),
    },
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  // Every `requestFor*` variant funnels into `requestForWithOptions`, ahead of
  // the router's refusal.
  const asks = vi.spyOn(spine, "requestForWithOptions");
  bindingMock.spine = spine;
  bindingMock.addressableHostId = options.computerServes
    ? COMPUTER_HOST_ID
    : null;
  recordNegotiatedHostManifest(poolEntry.hostId, options.poolManifest);
  if (options.computerManifest !== null) {
    recordNegotiatedHostManifest(COMPUTER_HOST_ID, options.computerManifest);
  }
  for (const computer of options.additionalComputers ?? []) {
    recordNegotiatedHostManifest(computer.hostId, computer.manifest);
  }
  return {
    queryClient,
    messenger,
    sentTo: (method) =>
      messenger.calls
        .filter((call) => call.method === method)
        .map((call) => call.authority.endpoint.hostId),
    askedFor: (method) =>
      asks.mock.calls.filter((args) => args[1] === method).length,
    sentMethods: () => messenger.calls.map((call) => call.method),
  };
}
