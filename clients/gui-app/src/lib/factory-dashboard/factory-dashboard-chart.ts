import {
  groupLabel,
  groupTotals,
  METRIC_TITLES,
  originInTraffic,
  ratioTitle,
  type FactoryMetricsOkResult,
  type FactoryWorkWidget,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import {
  formatMetricFigure,
  isRatioQuery,
  metricValue,
} from "@/lib/factory-dashboard/factory-metric-value";
import type { ChartDays } from "@/lib/factory-dashboard/dashboard-bar-chart";
import {
  factoryMetricSides,
  type FactoryMetric,
  type FactoryTraffic,
  type FactoryWorkItemKind,
  type HostFactoryMetricsResponse,
} from "@traycer/protocol/host/factory-dashboard";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import type { UsageChartColumn } from "@/lib/usage-analytics/usage-chart-data";
import {
  buildUsageSeriesScale,
  USAGE_SERIES_OTHER_KEY,
  type UsageSeriesScale,
} from "@/lib/usage-analytics/usage-series-scale";

const TOTAL_SERIES_KEY = "total";

const OTHER_KIND_COLOR = "var(--usage-series-other)";

/** Kinds from the bottom of a bar up, so each keeps its place in every bar. */
const WORK_KIND_SERIES: ReadonlyArray<{
  readonly kind: FactoryWorkItemKind;
  readonly color: string;
}> = [
  { kind: "pull_request", color: "var(--work-kind-pull-request)" },
  { kind: "review", color: "var(--work-kind-review)" },
  { kind: "artifact", color: "var(--work-kind-artifact)" },
  { kind: "answer", color: "var(--work-kind-answer)" },
  { kind: "other", color: OTHER_KIND_COLOR },
];

/**
 * Metrics counted once per item in whatever they cover. Their days do not add
 * up to a week or a period, so they keep one bar a day and have no total.
 */
const COUNTED_ONCE: ReadonlySet<FactoryMetric> = new Set([
  "work.iteratedItems",
  "work.defectRate",
  "work.openDefects",
]);

function countedOnce(query: FactoryWorkWidget["query"]): boolean {
  return factoryMetricSides(query).some((side) => COUNTED_ONCE.has(side));
}

/** Whether a widget's bars are weeks in a period long enough for them. */
export function drawsWeeks(
  widget: FactoryWorkWidget,
  weekly: boolean,
): boolean {
  return (
    weekly &&
    widget.visualization === "timeseries" &&
    !countedOnce(widget.query)
  );
}

/**
 * The x-axis for a metrics response, anchored on the response's own window
 * the same way the usage chart anchors on its summary's, so both charts in
 * the dialog end on the same day.
 */
export function factoryWindowDays(
  window: HostFactoryMetricsResponse["window"],
): readonly string[] {
  return lastNCalendarDays(
    window.windowDays,
    window.timezone,
    window.endAtExclusive - 1,
  );
}

export interface FactoryChart {
  readonly columns: readonly UsageChartColumn[];
  readonly scale: UsageSeriesScale;
  /**
   * Each series over the period. `null` where days do not add up: a ratio,
   * whose day with nothing to divide by is a gap and not a zero, and a metric
   * counted once per item.
   */
  readonly totals: ReadonlyMap<string, number> | null;
  readonly formatValue: (value: number) => string;
}

/** Each series summed over the bars. */
export function seriesTotals(
  columns: readonly UsageChartColumn[],
): ReadonlyMap<string, number> {
  const totals = new Map<string, number>();
  for (const { segments } of columns) {
    for (const { seriesKey, value } of segments)
      totals.set(seriesKey, (totals.get(seriesKey) ?? 0) + value);
  }
  return totals;
}

interface DayCell {
  count: number;
  denominator: number;
}

function seriesKeys(
  result: FactoryMetricsOkResult,
  groupBy: "origin" | "kind" | null,
  traffic: FactoryTraffic,
): readonly string[] {
  if (groupBy === null) return [TOTAL_SERIES_KEY];
  const groups = groupTotals(result, groupBy, traffic).map(
    (entry) => entry.group,
  );
  if (groupBy === "origin") return groups;
  return WORK_KIND_SERIES.map((entry) => entry.kind).filter((kind) =>
    groups.includes(kind),
  );
}

/**
 * The bars of a work timeseries, one series per group, each in the unit its
 * figure is read in. A ratio is drawn as one series whatever its
 * grouping: stacked rates would add percentages of different cohorts.
 */
export function buildFactoryChart(input: {
  readonly widget: FactoryWorkWidget;
  readonly result: FactoryMetricsOkResult;
  readonly days: ChartDays;
  readonly traffic: FactoryTraffic;
}): FactoryChart {
  const { widget, result, days, traffic } = input;
  const { query } = widget;
  const ratio = isRatioQuery(query);
  const groupBy = ratio ? null : query.groupBy;
  const keys = seriesKeys(result, groupBy, traffic);
  const byDay = new Map<string, Map<string, DayCell>>();
  for (const row of result.rows) {
    const day = row.day === null ? undefined : days.keyOf.get(row.day);
    if (day === undefined) continue;
    if (
      groupBy === "origin" &&
      row.group !== null &&
      !originInTraffic(row.group, traffic)
    )
      continue;
    const key = groupBy === null ? TOTAL_SERIES_KEY : (row.group ?? "");
    const cells = byDay.get(day) ?? new Map<string, DayCell>();
    const cell = cells.get(key) ?? { count: 0, denominator: 0 };
    cell.count += row.count;
    cell.denominator += row.denominator ?? 0;
    cells.set(key, cell);
    byDay.set(day, cells);
  }
  const columns = days.keys.map((day) => {
    const cells = byDay.get(day);
    const segments = keys.flatMap((seriesKey) => {
      const cell = cells?.get(seriesKey) ?? { count: 0, denominator: 0 };
      const value = metricValue(query, cell);
      return value === null ? [] : [{ seriesKey, value }];
    });
    return {
      day,
      segments,
      total: segments.reduce((sum, segment) => sum + segment.value, 0),
    };
  });
  const base = buildUsageSeriesScale(keys);
  return {
    columns,
    totals: ratio || countedOnce(query) ? null : seriesTotals(columns),
    scale: {
      ...base,
      colorVar: (seriesKey) =>
        groupBy === "kind"
          ? (WORK_KIND_SERIES.find((entry) => entry.kind === seriesKey)
              ?.color ?? OTHER_KIND_COLOR)
          : base.colorVar(seriesKey),
      labelFor: (seriesKey) => {
        if (seriesKey === USAGE_SERIES_OTHER_KEY) return "Other";
        if (groupBy !== null) return groupLabel(groupBy, seriesKey);
        return query.per === null
          ? METRIC_TITLES[query.metric]
          : ratioTitle(query.metric, query.per, traffic);
      },
    },
    formatValue: (value) => formatMetricFigure(query, value),
  };
}
