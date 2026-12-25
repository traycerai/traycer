import { useEffect, useEffectEvent, useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  FactoryMetricResult,
  FactoryWidgetV2,
  FactoryWorkLabel,
} from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import { useFactoryMetricsQueries } from "@/hooks/factory-dashboard/use-factory-metrics-queries";
import { retryDashboardRead } from "@/lib/factory-dashboard/dashboard-retry";
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import {
  factoryFreshness,
  indexFactoryMetrics,
  planFactoryMetrics,
  type FactoryFreshness,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import type { MetricsWindow } from "@/lib/factory-dashboard/factory-work-figures";

/** What one `work` widget draws from. */
export interface WorkWidgetMetrics {
  /** `null` while its request is on its way, and after it failed. */
  readonly result: FactoryMetricResult | null;
  readonly companion: FactoryMetricResult | null;
  /** The window `result` covers: requests can be answered on two days. */
  readonly window: MetricsWindow | null;
  /** A request it needs failed and left no answer to draw. */
  readonly failed: boolean;
  readonly retry: () => void;
  readonly tooManyLabels: boolean;
  readonly hiddenByLabels: boolean;
}

export interface DashboardTabMetrics {
  readonly forWidget: (widgetId: string) => WorkWidgetMetrics;
  readonly freshness: FactoryFreshness;
}

/**
 * How soon a tab reads its counts again while the host says they are catching
 * up, rather than waiting out the usual pace.
 */
const LAGGING_REREAD_MS = 30_000;

export function useLaggingReread(lagging: boolean, reread: () => void): void {
  const tick = useEffectEvent(reread);
  useEffect(() => {
    if (!lagging) return;
    return startVisibleInterval({
      tick: () => tick(),
      intervalMs: LAGGING_REREAD_MS,
      fireOnShow: true,
    });
  }, [lagging]);
}

/**
 * Asks for a tab's `work` widgets together, in as few requests as the host's
 * limit allows. A request that fails fails its own widgets only.
 */
export function useDashboardTabMetrics(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string;
  readonly epicId: string;
  readonly windowDays: number;
  readonly widgets: readonly FactoryWidgetV2[];
  readonly labelFilter: readonly FactoryWorkLabel[];
  readonly enabled: boolean;
}): DashboardTabMetrics {
  const { hostId, widgets, labelFilter } = input;
  const plan = useMemo(
    () => planFactoryMetrics(widgets, labelFilter),
    [widgets, labelFilter],
  );
  const queries = useFactoryMetricsQueries({
    client: input.client,
    epicId: input.epicId,
    windowDays: input.windowDays,
    batches: plan.batches,
    enabled: input.enabled && plan.batches.length > 0,
  });
  const answered = indexFactoryMetrics(queries.map((query) => query.data));
  const freshness = factoryFreshness(answered.values());
  useLaggingReread(input.enabled && freshness.lagging, () => {
    for (const query of queries) void query.refetch();
  });
  const resultOf = (queryId: string | undefined): FactoryMetricResult | null =>
    queryId === undefined ? null : (answered.get(queryId) ?? null);
  const requestOf = (queryId: string | undefined) => {
    const batch = plan.batches.findIndex((queriesOfBatch) =>
      queriesOfBatch.some((query) => query.queryId === queryId),
    );
    return batch === -1 ? undefined : queries[batch];
  };
  return {
    freshness,
    forWidget: (widgetId) => {
      const queryId = plan.primaryQueryIds.get(widgetId);
      const companionId = plan.companionQueryIds.get(widgetId);
      const request = requestOf(queryId);
      const requests = [...new Set([request, requestOf(companionId)])].filter(
        (entry) => entry !== undefined,
      );
      return {
        result: resultOf(queryId),
        companion: resultOf(companionId),
        window: request?.data?.window ?? null,
        failed: [queryId, companionId].some(
          (id) =>
            resultOf(id) === null && (requestOf(id)?.error ?? null) !== null,
        ),
        retry: () => {
          if (requests.length === 0) return;
          retryDashboardRead(hostId, () =>
            Promise.all(requests.map((entry) => entry.refetch())),
          );
        },
        tooManyLabels: plan.tooManyLabels.has(widgetId),
        hiddenByLabels: plan.hiddenByLabels.has(widgetId),
      };
    },
  };
}
