import {
  defaultFactoryDashboardTab,
  type FactoryMetricQuery,
  type FactoryWorkLabel,
} from "@traycer/protocol/host/factory-dashboard";
import type {
  FactoryMetricsOkResult,
  FactoryWorkWidget,
} from "@/lib/factory-dashboard/factory-dashboard-model";

function deliveriesWidget(): FactoryWorkWidget {
  const widget = defaultFactoryDashboardTab("work").widgets.find(
    (candidate) => candidate.widgetId === "firstDeliveries",
  );
  if (widget?.source !== "work") throw new Error("no deliveries chart");
  return widget;
}

/** Overview's work card draws Work's own chart, so the two never disagree. */
export const DELIVERIES_WIDGET: FactoryWorkWidget = deliveriesWidget();

export function deliveriesQuery(
  labels: readonly FactoryWorkLabel[],
): FactoryMetricQuery {
  const { query } = DELIVERIES_WIDGET;
  return {
    ...query,
    queryId: "deliveries",
    filters: {
      ...query.filters,
      labels: labels.length === 0 ? null : [...labels],
    },
  };
}

/** What came before `firstDay`, out of an answer that reaches further back. */
export function countBefore(
  result: FactoryMetricsOkResult,
  firstDay: string,
): number {
  return result.rows.reduce(
    (sum, row) =>
      row.day !== null && row.day < firstDay ? sum + row.count : sum,
    0,
  );
}
