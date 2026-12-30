import { vi } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host";
import type { TaskContextResult } from "@traycer/protocol/host/epic/unary-schemas";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

export function taskHolderBinding(
  epicId: string,
  answer: () => Promise<TaskContextResult>,
  fleet: {
    readonly computers: readonly HostDirectoryEntry[];
    readonly directoryRefreshing: boolean;
    readonly keptOnComputer: readonly string[];
    readonly listTaskHosts: (params: { readonly taskId: string }) => void;
  },
) {
  const asked = vi.fn();
  const hostClient = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "first-open",
      handlers: {
        "epic.getTaskContexts": async () => {
          asked();
          return {
            tasks: { [epicId]: await answer() },
            localHomedTaskIds: [...fleet.keptOnComputer],
          };
        },
        "epic.listTaskHosts": (params) => {
          fleet.listTaskHosts(params);
          return { hosts: [] };
        },
      },
    }),
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) =>
      id === poolEntry.hostId
        ? poolEntry
        : (fleet.computers.find((computer) => computer.hostId === id) ?? null),
  });
  hostClient.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "test" }),
  );
  const binding = {
    hostClient,
    directory: {
      findById: (id: string) => (id === POOL_HOST_ID ? poolEntry : null),
      refresh: () => Promise.resolve(),
      snapshot: () => fleet.computers,
      hasSettledFleet: () => true,
      hasFailedDiscovery: () => false,
      isRefreshing: () => fleet.directoryRefreshing,
    },
  };
  return { binding, asked };
}
