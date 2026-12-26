import { useMemo } from "react";
import type { DashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import type { HostFactoryMetricsResponse } from "@traycer/protocol/host/factory-dashboard";
import { useLaggingReread } from "@/hooks/factory-dashboard/use-dashboard-tab-metrics";
import { useFactoryMetricsQueries } from "@/hooks/factory-dashboard/use-factory-metrics-queries";
import { useWorkItemsListQuery } from "@/hooks/factory-dashboard/use-work-items-list-query";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { retryDashboardRead } from "@/lib/factory-dashboard/dashboard-retry";
import {
  countBefore,
  deliveriesQuery,
} from "@/lib/factory-dashboard/dashboard-summary";
import { factoryWindowDays } from "@/lib/factory-dashboard/factory-dashboard-chart";
import {
  factoryFreshness,
  type FactoryFreshness,
  type FactoryMetricsOkResult,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import {
  factoryOkResult,
  type MetricsWindow,
} from "@/lib/factory-dashboard/factory-work-figures";

/** As many items as the default recent work beside the card, to share its answer. */
const LISTED_ITEMS = 5;

const NO_COUNTS = { revised: null, openDefects: null };

export interface WorkSummary {
  readonly deliveries: {
    readonly result: FactoryMetricsOkResult;
    readonly window: MetricsWindow;
  } | null;
  readonly freshness: FactoryFreshness;
  readonly failed: boolean;
  readonly retry: () => void;
  /** Delivered in the period before; `null` while unread or not compared. */
  readonly before: number | null;
  /** `null` while unread, and from a computer that does not count them. */
  readonly revised: number | null;
  readonly openDefects: number | null;
}

function answeredDeliveries(
  response: HostFactoryMetricsResponse | undefined,
): WorkSummary["deliveries"] {
  if (response === undefined) return null;
  const result = factoryOkResult(response.results.at(0) ?? null);
  return result === null ? null : { result, window: response.window };
}

/**
 * Its days before the period are the period before, while both answers end on
 * the same day: they are two requests, and midnight can fall between them.
 */
function deliveredBefore(
  withPrior: WorkSummary["deliveries"],
  deliveries: WorkSummary["deliveries"],
): number | null {
  if (withPrior === null || deliveries === null) return null;
  const days = factoryWindowDays(deliveries.window);
  if (factoryWindowDays(withPrior.window).at(-1) !== days.at(-1)) return null;
  return countBefore(withPrior.result, days[0]);
}

/** What Overview's work card shows: deliveries, what changed, and defects. */
export function useWorkSummary(scope: DashboardTabScope): WorkSummary {
  const { client, epicId, hostId, open, range, labelFilter } = scope;
  const batches = useMemo(
    () => [[deliveriesQuery(labelFilter)]],
    [labelFilter],
  );
  const [current] = useFactoryMetricsQueries({
    client,
    epicId,
    windowDays: range.windowDays,
    batches,
    enabled: open,
  });
  const compared = range.priorLabel !== null;
  const [both] = useFactoryMetricsQueries({
    client,
    epicId,
    windowDays: range.windowDays * 2,
    batches,
    enabled: open && compared,
  });
  const itemsSupported = useHostSupportsMethod(hostId, "host.work.items.list");
  const items = useWorkItemsListQuery({
    client,
    hostId,
    epicId,
    windowDays: range.windowDays,
    basis: "delivered",
    state: null,
    kinds: null,
    labels: labelFilter.length === 0 ? null : labelFilter,
    limit: LISTED_ITEMS,
    enabled: open && itemsSupported,
  });
  const counts = items.data?.counts ?? NO_COUNTS;
  const deliveries = answeredDeliveries(current.data);
  const withPrior = compared ? answeredDeliveries(both.data) : null;
  const freshness = factoryFreshness(current.data?.results ?? []);
  // Behind too, the tab's own counts already have all of it read again.
  useLaggingReread(
    epicId,
    open && freshness.lagging && !scope.metrics.freshness.lagging,
  );
  return {
    deliveries,
    freshness,
    failed:
      (current.error !== null && current.data === undefined) ||
      (items.error !== null && items.data === undefined) ||
      (current.data !== undefined && deliveries === null),
    retry: () =>
      retryDashboardRead(hostId, () =>
        Promise.all([
          current.refetch(),
          compared ? both.refetch() : null,
          itemsSupported ? items.refetch() : null,
        ]),
      ),
    before: deliveredBefore(withPrior, deliveries),
    revised: counts.revised,
    openDefects: counts.openDefects,
  };
}
