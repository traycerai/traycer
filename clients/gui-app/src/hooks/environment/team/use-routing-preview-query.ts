import type { TierGroup } from "@traycer/protocol/host/fallback-policy";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";

const METHOD = "providers.fallbackPolicy.previewTierGroups";

/** Preview the explicit draft on the matching computer, including blank rows. */
export function useConfigurationRoutingPreviewQuery(
  groups: readonly TierGroup[],
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
) {
  const source = useConfigurationSource();
  const viewerId = useCloudChatViewerId();
  const line = useHostMethodSchemaVersion(hostId, METHOD);
  const patterns =
    line !== null &&
    ((line.major === 1 && line.minor >= 1) || line.major === 2);
  return useHostQuery({
    client,
    cacheKeyIdentity:
      source.kind === "pool" ? [viewerId, source.environmentId] : undefined,
    method: METHOD,
    params: { groups: [...groups] },
    requiredHostMethodVersion: () =>
      line === null ? null : { method: METHOD, version: line },
    options: {
      enabled: client !== null && patterns && groups.length > 0,
      staleTime: 30_000,
    },
  });
}
