import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  FactoryMetricQuery,
  HostFactoryMetricsResponse,
} from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostQueries } from "@/hooks/host/use-host-queries";
import type { HostQueryResult } from "@/hooks/host/use-host-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import { USAGE_SUMMARY_RESPONSE_TIMEOUT_MS } from "@/lib/usage-analytics/usage-summary-timing";

/**
 * `host.factory.metrics`, one request per batch of a dashboard's queries
 * (`planFactoryMetrics`). Enabled only while the dialog is open, like the
 * usage read beside it.
 */
export function useFactoryMetricsQueries(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly windowDays: number;
  readonly batches: readonly (readonly FactoryMetricQuery[])[];
  readonly enabled: boolean;
}): Array<HostQueryResult<HostFactoryMetricsResponse>> {
  const viewerId = useCloudChatViewerId();
  const { epicId, windowDays, batches } = input;
  const requests = useMemo(() => {
    const timezone = getViewerTimeZone();
    return batches.map((queries) => ({
      method: "host.factory.metrics" as const,
      params: { epicId, timezone, windowDays, queries: [...queries] },
    }));
  }, [batches, epicId, windowDays]);
  return useHostQueries<HostRpcRegistry, "host.factory.metrics">({
    client: input.client,
    requests,
    cacheKeyIdentity: viewerId,
    responseTimeoutMs: USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
    options: { enabled: input.enabled, poll: false },
  });
}
