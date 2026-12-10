import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type { UsageOwnerScope } from "@traycer/protocol/host/usage-analytics/schemas";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import { USAGE_SUMMARY_RESPONSE_TIMEOUT_MS } from "@/lib/usage-analytics/usage-summary-timing";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";

export function useSandboxUsageSummary(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string | null;
  readonly owner: UsageOwnerScope | null;
  readonly windowDays: number;
  readonly enabled: boolean;
  readonly membershipKey: string | null;
}) {
  const viewerId = useCloudChatViewerId();
  const authorized = useCloudChatHasCloudAuthorization() && viewerId.length > 0;
  const params = useMemo(
    () => ({
      epicId: input.epicId,
      owner: input.owner,
      timezone: getViewerTimeZone(),
      windowDays: input.windowDays,
    }),
    [input.epicId, input.owner, input.windowDays],
  );
  const query = useHostQuery<HostRpcRegistry, "host.usage.sandboxSummary">({
    cacheKeyIdentity: [viewerId, input.membershipKey],
    client: input.client,
    method: "host.usage.sandboxSummary",
    responseTimeoutMs: USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
    params,
    preflight: cloudVerdictPreflight("host.usage.sandboxSummary"),
    options: {
      enabled: input.enabled && authorized,
      poll: false,
      // A previously seen task-host set can recur after membership changes.
      // Re-prove its report before showing the cached answer again.
      ...(input.membershipKey === null ? {} : { staleTime: 0 }),
    },
  });
  return {
    ...query,
    timezone: params.timezone,
    data: query.isEnabled ? query.data : undefined,
  };
}
