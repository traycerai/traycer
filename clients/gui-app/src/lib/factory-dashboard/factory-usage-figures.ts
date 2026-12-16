import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";
import {
  formatCount,
  formatPercent,
  type FactoryUsageWidget,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import type {
  BarsMode,
  FactoryBarRow,
  FactoryTableRow,
} from "@/lib/factory-dashboard/factory-work-figures";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import {
  formatDayLabel,
  formatMetricValue,
} from "@/lib/usage-analytics/format-metric-value";
import {
  bucketMetricValue,
  buildUsageChartColumns,
  buildUsageSeriesScaleForBuckets,
  sumTokenTotals,
  type UsageBucket,
  type UsageChartColumn,
  type UsageChartGroupBy,
  type UsageMetric,
} from "@/lib/usage-analytics/usage-chart-data";
import { USAGE_METRIC_LABELS } from "@/lib/usage-analytics/usage-metric-labels";
import {
  buildUsageSeriesScale,
  type UsageSeriesScale,
} from "@/lib/usage-analytics/usage-series-scale";

type UsageSummary = UsageSummaryResponse["summary"];

export const USAGE_EMPTY_COPY = "No model usage in this period.";

/** A usage widget's own title, else one named for what it shows. */
export function usageWidgetTitle(
  widget: FactoryUsageWidget,
  metric: UsageMetric,
): string {
  if (widget.title !== null) return widget.title;
  const label = USAGE_METRIC_LABELS[metric];
  if (widget.visualization === "stat") return label;
  if (widget.visualization === "timeseries" || widget.query.bucket === "day")
    return `${label} by day`;
  return widget.query.groupBy === "model"
    ? `${label} by model`
    : `${label} by harness`;
}

/** The grouping a usage widget folds by; ungrouped figures fold by harness. */
function usageGroupBy(widget: FactoryUsageWidget): UsageChartGroupBy {
  return widget.query.groupBy ?? "harness";
}

/** Token and turn totals; cost has its own figure with its coverage notes. */
export function usageStatFigure(
  summary: UsageSummary,
  metric: "tokens" | "turns",
): { readonly value: string; readonly detail: string | null } {
  if (metric === "turns") {
    return { value: formatCount(summary.totals.factCount), detail: null };
  }
  return {
    value: formatMetricValue(sumTokenTotals(summary.totals.tokens), metric),
    detail: "Includes cached input and output",
  };
}

interface UsageTotal {
  readonly key: string;
  readonly value: number;
}

function sumBy(
  buckets: readonly UsageBucket[],
  keyOf: (bucket: UsageBucket) => string,
  metric: UsageMetric,
): UsageTotal[] {
  const totals = new Map<string, number>();
  for (const bucket of buckets) {
    const key = keyOf(bucket);
    totals.set(key, (totals.get(key) ?? 0) + bucketMetricValue(bucket, metric));
  }
  return [...totals].map(([key, value]) => ({ key, value }));
}

function groupTotalsOf(
  buckets: readonly UsageBucket[],
  groupBy: UsageChartGroupBy,
  metric: UsageMetric,
): readonly UsageTotal[] {
  return sumBy(
    buckets,
    (bucket) => (groupBy === "harness" ? bucket.harnessId : bucket.model),
    metric,
  ).sort((a, b) => b.value - a.value);
}

function dayTotalsOf(
  buckets: readonly UsageBucket[],
  metric: UsageMetric,
): readonly UsageTotal[] {
  return sumBy(buckets, (bucket) => bucket.day, metric).sort((a, b) =>
    a.key.localeCompare(b.key),
  );
}

export function usageBarRows(
  widget: FactoryUsageWidget,
  summary: UsageSummary,
  metric: UsageMetric,
  mode: BarsMode,
): readonly FactoryBarRow[] {
  const byDay = widget.query.bucket === "day";
  const totals = byDay
    ? dayTotalsOf(summary.buckets, metric)
    : groupTotalsOf(summary.buckets, usageGroupBy(widget), metric);
  const sum = totals.reduce((acc, row) => acc + row.value, 0);
  return totals.map((row) => ({
    key: row.key,
    label: byDay ? formatDayLabel(row.key) : row.key,
    magnitude: row.value,
    value:
      mode === "share"
        ? formatPercent(sum === 0 ? 0 : row.value / sum)
        : formatMetricValue(row.value, metric),
    secondary: false,
  }));
}

function usageTableKeyColumn(widget: FactoryUsageWidget): string {
  if (widget.query.bucket === "day") return "Day";
  return usageGroupBy(widget) === "harness" ? "Harness" : "Model";
}

/** One row per day, or per harness or model, with the metric's total. */
export function usageTable(
  widget: FactoryUsageWidget,
  summary: UsageSummary,
  metric: UsageMetric,
): {
  readonly columns: readonly string[];
  readonly rows: readonly FactoryTableRow[];
} {
  const byDay = widget.query.bucket === "day";
  const keyColumn = usageTableKeyColumn(widget);
  const valueColumn = USAGE_METRIC_LABELS[metric];
  const totals = byDay
    ? dayTotalsOf(summary.buckets, metric)
    : groupTotalsOf(summary.buckets, usageGroupBy(widget), metric);
  return {
    columns: [keyColumn, valueColumn],
    rows: totals.map((row) => ({
      key: row.key,
      cells: [
        {
          column: keyColumn,
          value: byDay ? formatDayLabel(row.key) : row.key,
        },
        { column: valueColumn, value: formatMetricValue(row.value, metric) },
      ],
    })),
  };
}

export interface UsageWidgetChart {
  readonly columns: readonly UsageChartColumn[];
  readonly scale: UsageSeriesScale;
  /** `null` for a single series: the widget names it. */
  readonly groupBy: UsageChartGroupBy | null;
}

/**
 * Day columns for a usage timeseries widget, on the summary's own window
 * like the usage panel's chart. An ungrouped widget folds every harness into
 * one series.
 */
export function usageWidgetChart(
  widget: FactoryUsageWidget,
  summary: UsageSummary,
  metric: UsageMetric,
): UsageWidgetChart {
  const days = lastNCalendarDays(
    summary.window.windowDays,
    summary.window.timezone,
    summary.window.endAtExclusive - 1,
  );
  const groupBy = usageGroupBy(widget);
  const scale = buildUsageSeriesScaleForBuckets(summary.buckets, groupBy);
  const columns = buildUsageChartColumns({
    days,
    buckets: summary.buckets,
    scale,
    metric,
    groupBy,
  });
  if (widget.query.groupBy !== null) return { columns, scale, groupBy };
  const single = buildUsageSeriesScale(["total"]);
  return {
    columns: columns.map((column) => ({
      day: column.day,
      segments: [{ seriesKey: "total", value: column.total }],
      total: column.total,
    })),
    scale: { ...single, labelFor: () => USAGE_METRIC_LABELS[metric] },
    groupBy: null,
  };
}
