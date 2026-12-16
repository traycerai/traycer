import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  FactoryCustomMetricQuery,
  HostFactoryMetricsCustomResponse,
} from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useHostQuery,
  type SingleHostQueryResult,
} from "@/hooks/host/use-host-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import { USAGE_SUMMARY_RESPONSE_TIMEOUT_MS } from "@/lib/usage-analytics/usage-summary-timing";

/**
 * `host.factory.metrics.custom`: one custom metric widget's figures over the
 * dashboard's window, at the definition version the widget is pinned to.
 */
export function useFactoryCustomMetricQuery(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly windowDays: number;
  readonly query: FactoryCustomMetricQuery;
  readonly enabled: boolean;
}): SingleHostQueryResult<HostFactoryMetricsCustomResponse> {
  const viewerId = useCloudChatViewerId();
  const { epicId, windowDays, query } = input;
  const params = useMemo(
    () => ({
      epicId,
      timezone: getViewerTimeZone(),
      windowDays,
      query: {
        ...query,
        labels: query.labels === null ? null : [...query.labels],
      },
    }),
    [epicId, windowDays, query],
  );
  return useHostQuery<HostRpcRegistry, "host.factory.metrics.custom">({
    cacheKeyIdentity: [viewerId],
    client: input.client,
    method: "host.factory.metrics.custom",
    params,
    responseTimeoutMs: USAGE_SUMMARY_RESPONSE_TIMEOUT_MS,
    options: { enabled: input.enabled, poll: true },
  });
}
