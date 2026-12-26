import { useMemo, useState, type ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { DashboardToggleBarChart } from "@/components/factory-dashboard/dashboard-bar-chart";
import {
  DashboardChartChoices,
  DashboardChartHeading,
} from "@/components/factory-dashboard/dashboard-chart-choices";
import { useDashboardTabScope } from "@/components/factory-dashboard/dashboard-tab-scope";
import {
  FactoryBarsBody,
  FactoryNotByLabel,
  FactoryStatBody,
  FactoryWidgetCard,
  FactoryWidgetFailed,
} from "@/components/factory-dashboard/factory-widget-card";
import { useDashboardUsageQuery } from "@/hooks/factory-dashboard/use-dashboard-usage-query";
import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";
import {
  barLabel,
  chartDays,
  dashboardChartHeight,
  STAT_HEIGHT,
} from "@/lib/factory-dashboard/dashboard-bar-chart";
import { retryDashboardRead } from "@/lib/factory-dashboard/dashboard-retry";
import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";
import {
  buildUsageBars,
  formatUsageMetric,
  usageChartNotes,
  usageStat,
  usageWindowDays,
} from "@/lib/factory-dashboard/dashboard-usage";
import type { UsageChartView } from "@/lib/factory-dashboard/dashboard-usage-choices";
import {
  factoryWidgetTitle,
  perWeekTitle,
} from "@/lib/factory-dashboard/factory-dashboard-model";

type UsageWidget = DashboardWidgetOf<"usage">;

/**
 * One figure or chart of the task's usage, all from the period's summary. A
 * daily chart starts as the agent set it, and its viewer may then have it show
 * another figure or split.
 */
export function DashboardUsageWidget(props: {
  readonly widget: UsageWidget;
}): ReactNode {
  const { metric, groupBy } = props.widget.query;
  const [view, setView] = useState<UsageChartView>({ metric, groupBy });
  const widget = useMemo(
    () => ({ ...props.widget, query: { ...props.widget.query, ...view } }),
    [props.widget, view],
  );
  const scope = useDashboardTabScope();
  const query = useDashboardUsageQuery(scope, {
    withPrior: false,
    enabled: true,
  });
  const title = factoryWidgetTitle(widget, "all");
  const chart = widget.visualization === "timeseries";
  const choices = {
    widget: props.widget,
    view,
    weekly: scope.range.weekly,
    onChange: setView,
  };
  const noted =
    widget.visualization !== "stat" &&
    scope.labelFilter.length === 0 &&
    query.data !== undefined;
  return (
    <FactoryWidgetCard
      widgetId={widget.widgetId}
      title={chart && scope.range.weekly ? perWeekTitle(title) : title}
      span={widget.layout.span}
      frame="card"
      heading={
        chart && widget.title === null ? (
          <DashboardChartHeading {...choices} />
        ) : undefined
      }
      controls={
        chart && widget.title !== null ? (
          <DashboardChartChoices {...choices} />
        ) : null
      }
      notes={noted ? usageChartNotes(query.data, view.metric) : []}
    >
      <UsageWidgetState
        widget={widget}
        data={query.data}
        failed={query.error !== null && query.data === undefined}
        onRetry={() => retryDashboardRead(scope.hostId, query.refetch)}
      />
    </FactoryWidgetCard>
  );
}

const MUTED_TEXT = "text-ui-sm text-muted-foreground";

function UsageWidgetState(props: {
  readonly widget: UsageWidget;
  readonly data: UsageSummaryResponse | undefined;
  readonly failed: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  const { widget, data } = props;
  const { labelFilter } = useDashboardTabScope();
  const stat = widget.visualization === "stat";
  // A turn belongs to no work item, so no label narrows usage.
  if (labelFilter.length > 0) return <FactoryNotByLabel />;
  const height = stat ? STAT_HEIGHT : dashboardChartHeight("wide");
  if (props.failed) {
    return <FactoryWidgetFailed height={height} onRetry={props.onRetry} />;
  }
  if (data === undefined) return <Skeleton className={height} />;
  if (stat)
    return <FactoryStatBody {...usageStat(data, widget.query.metric)} />;
  if (data.summary.totals.factCount === 0) {
    return <p className={MUTED_TEXT}>No usage in this period.</p>;
  }
  return <UsageWidgetFigure widget={widget} data={data} />;
}

/** Usage over time, or one row per harness, model or day. */
function UsageWidgetFigure(props: {
  readonly widget: UsageWidget;
  readonly data: UsageSummaryResponse;
}): ReactNode {
  const { widget, data } = props;
  const { weekly } = useDashboardTabScope().range;
  const { metric, groupBy } = widget.query;
  const bars = useMemo(
    () =>
      buildUsageBars({
        buckets: data.summary.buckets,
        days: chartDays(usageWindowDays(data.summary.window), weekly),
        metric,
        groupBy,
      }),
    [data, weekly, metric, groupBy],
  );
  if (widget.visualization === "timeseries") {
    return (
      <DashboardToggleBarChart
        // The series a viewer hid are of one split.
        key={String(groupBy)}
        {...bars}
        weekly={weekly}
        formatValue={(value) => formatUsageMetric(value, metric)}
        caption={factoryWidgetTitle(widget, "all")}
        size="wide"
      />
    );
  }
  const rows =
    groupBy === null
      ? bars.columns.map((column) => ({
          key: column.day,
          label: barLabel(column.day, weekly),
          magnitude: column.total,
        }))
      : bars.scale.order.map((seriesKey) => ({
          key: seriesKey,
          label: bars.scale.labelFor(seriesKey),
          magnitude: bars.totals.get(seriesKey) ?? 0,
        }));
  return (
    <FactoryBarsBody
      rows={rows.map((row) => ({
        ...row,
        value: formatUsageMetric(row.magnitude, metric),
        secondary: false,
      }))}
      empty="No usage in this period."
    />
  );
}
