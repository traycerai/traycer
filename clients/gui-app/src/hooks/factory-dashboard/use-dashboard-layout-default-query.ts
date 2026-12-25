import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostFactoryDashboardLayoutDefaultResponse } from "@traycer/protocol/host/factory-dashboard";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  useHostQuery,
  type SingleHostQueryResult,
} from "@/hooks/host/use-host-query";
import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import type { HostRpcRegistry } from "@/lib/host";

/**
 * The layout the person's new tasks start with, from the peer that answers
 * for the person's account: a team's computer never does. `client` is the
 * surface's own, which a build without Traycer cloud's peer asks.
 */
export function useDashboardLayoutDefaultQuery(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
}): SingleHostQueryResult<HostFactoryDashboardLayoutDefaultResponse> {
  const viewerId = useCloudChatViewerId();
  return useHostQuery<HostRpcRegistry, "host.factory.dashboard.layoutDefault">({
    cacheKeyIdentity: [viewerId],
    client: usePoolTierHostClient(input.client),
    method: "host.factory.dashboard.layoutDefault",
    params: { action: "read", epicId: input.epicId },
    // Another device can have changed it since this window last asked.
    options: { enabled: viewerId.length > 0, refetchOnMount: "always" },
  });
}
