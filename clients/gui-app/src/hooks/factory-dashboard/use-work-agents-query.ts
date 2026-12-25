import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostWorkAgentsResponse } from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useHostQuery,
  type SingleHostQueryResult,
} from "@/hooks/host/use-host-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import type { DashboardPeriodRange } from "@/lib/factory-dashboard/dashboard-period";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import { USAGE_SUMMARY_RESPONSE_TIMEOUT_MS } from "@/lib/usage-analytics/usage-summary-timing";

/** `host.work.agents`: the task's bots and threads with their work and usage. */
export function useWorkAgentsQuery(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly range: DashboardPeriodRange;
  readonly enabled: boolean;
}): SingleHostQueryResult<HostWorkAgentsResponse> {
  const viewerId = useCloudChatViewerId();
  const { epicId } = input;
  const { windowDays, wholeTask } = input.range;
  const params = useMemo(
    () => ({
      epicId,
      timezone: getViewerTimeZone(),
      windowDays,
      window: wholeTask ? ("epic" as const) : null,
    }),
    [epicId, windowDays, wholeTask],
  );
  return useHostQuery<HostRpcRegistry, "host.work.agents">({
    cacheKeyIdentity: [viewerId],
    client: input.client,
    method: "host.work.agents",
    params,
    responseTimeoutMs: USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
    options: { enabled: input.enabled, poll: false },
  });
}
