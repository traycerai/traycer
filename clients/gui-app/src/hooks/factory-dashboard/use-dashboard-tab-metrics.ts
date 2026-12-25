import { useEffect, useMemo } from "react";
import { useQueryClient, type Query } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  FactoryMetricResult,
  FactoryWidgetV2,
  FactoryWorkLabel,
} from "@traycer/protocol/host/factory-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import { useFactoryMetricsQueries } from "@/hooks/factory-dashboard/use-factory-metrics-queries";
import { WORK_LIST_PAGES } from "@/hooks/factory-dashboard/use-work-list-query";
import { retryDashboardRead } from "@/lib/factory-dashboard/dashboard-retry";
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import {
  factoryFreshness,
  indexFactoryMetrics,
  planFactoryMetrics,
  type FactoryFreshness,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import type { MetricsWindow } from "@/lib/factory-dashboard/factory-work-figures";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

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

const FIGURE_READS = [
  "host.factory.metrics",
  "host.work.items.list",
  "host.usage.summary",
] as const;

/** The reads of a task's work and usage figures; not its full list's pages. */
export function dashboardFigureReads(epicId: string) {
  return {
    predicate: ({ queryKey }: Pick<Query, "queryKey">): boolean =>
      !queryKey.includes(WORK_LIST_PAGES) &&
      FIGURE_READS.some((method) =>
        hostQueryKeys.matchesTaskMethodOnAnyHost(queryKey, method, epicId),
      ),
  };
}

/** How soon an open tab is read again, faster while the host says counts lag. */
const LAGGING_REREAD_MS = 30_000;
const OPEN_REREAD_MS = 60_000;

function useFiguresReread(
  epicId: string,
  enabled: boolean,
  intervalMs: number,
): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    return startVisibleInterval({
      tick: () =>
        void queryClient.refetchQueries(
          { ...dashboardFigureReads(epicId), type: "active" },
          { cancelRefetch: false },
        ),
      intervalMs,
      fireOnShow: true,
    });
  }, [enabled, epicId, intervalMs, queryClient]);
}

/**
 * Reads all the figures on screen together, so none stays behind the others.
 * One still on its way is left to answer.
 */
export function useLaggingReread(epicId: string, lagging: boolean): void {
  useFiguresReread(epicId, lagging, LAGGING_REREAD_MS);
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
  useLaggingReread(input.epicId, input.enabled && freshness.lagging);
  useFiguresReread(
    input.epicId,
    input.enabled && !freshness.lagging,
    OPEN_REREAD_MS,
  );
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
