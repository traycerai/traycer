import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

/**
 * A second computer with its own messenger, for a case whose two computers
 * answer a hand-over differently.
 */
export function otherComputerClient(
  readNow: () => Promise<{ applied: boolean }>,
): HostClient<HostRpcRegistry> {
  const entry = {
    hostId: "other-computer",
    label: "Other computer",
    kind: "local" as const,
    websocketUrl: "ws://other-computer.invalid",
    version: "test",
    transportDialability: "dialable" as const,
  };
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: (hostId) => (hostId === entry.hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "other-computer",
      handlers: { "environment.readNow": readNow },
    }),
    schedulingPolicy: hostRpcSchedulingPolicy,
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return client.createRequester(entry);
}
