import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { FactoryDashboardV2 } from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useHostQuery,
  type SingleHostQueryResult,
} from "@/hooks/host/use-host-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";

/**
 * `host.factory.dashboard.get`: the task's tabs as its people and agents left
 * them. A host before tabs answers its Work widgets alone, which reads as
 * Overview, Work and Usage. Polls on the method's policy while the dashboard
 * is open, so an agent's change shows without reopening it.
 */
export function useFactoryDashboardQuery(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly enabled: boolean;
}): SingleHostQueryResult<FactoryDashboardV2> {
  const viewerId = useCloudChatViewerId();
  return useHostQuery<HostRpcRegistry, "host.factory.dashboard.get">({
    cacheKeyIdentity: [viewerId],
    client: input.client,
    method: "host.factory.dashboard.get",
    params: { epicId: input.epicId },
    options: { enabled: input.enabled, poll: true },
  });
}
