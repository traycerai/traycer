import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  factoryDashboardV1FromV2,
  type FactoryDashboardConfig,
} from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useHostQuery,
  type SingleHostQueryResult,
} from "@/hooks/host/use-host-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";

/**
 * `host.factory.dashboard.get`: the task's widgets as its bots left them,
 * inherited defaults with local overrides applied, in layout order. Read as
 * the Work tab alone, as a host before tabs answers it. Polls
 * on the method's policy while the dialog is open, so a bot's change shows
 * without reopening it.
 */
export function useFactoryDashboardQuery(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly enabled: boolean;
}): SingleHostQueryResult<FactoryDashboardConfig> {
  const viewerId = useCloudChatViewerId();
  return useHostQuery<
    HostRpcRegistry,
    "host.factory.dashboard.get",
    FactoryDashboardConfig
  >({
    cacheKeyIdentity: [viewerId],
    client: input.client,
    method: "host.factory.dashboard.get",
    params: { epicId: input.epicId },
    options: {
      enabled: input.enabled,
      poll: true,
      select: factoryDashboardV1FromV2,
    },
  });
}
