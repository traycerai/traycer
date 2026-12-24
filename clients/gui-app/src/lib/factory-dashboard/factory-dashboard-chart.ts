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
import type {
  FactoryTraffic,
  HostFactoryMetricsResponse,
} from "@traycer/protocol/host/factory-dashboard";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import type { UsageChartColumn } from "@/lib/usage-analytics/usage-chart-data";
import {
  buildUsageSeriesScale,
  USAGE_SERIES_OTHER_KEY,
  type UsageSeriesScale,
} from "@/lib/usage-analytics/usage-series-scale";

const TOTAL_SERIES_KEY = "total";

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
  /** A ratio: a day with nothing to divide by is a gap, not a zero. */
  readonly ratio: boolean;
  readonly formatValue: (value: number) => string;
}

interface DayCell {
  count: number;
  denominator: number;
}

/**
 * Day columns for a work timeseries, one series per group, each day in the
 * unit its figure is read in. A ratio is drawn as one series whatever its
 * grouping: stacked rates would add percentages of different cohorts.
 */
export function buildFactoryChart(input: {
  readonly widget: FactoryWorkWidget;
  readonly result: FactoryMetricsOkResult;
  readonly days: readonly string[];
  readonly traffic: FactoryTraffic;
}): FactoryChart {
  const { widget, result, days, traffic } = input;
  const { query } = widget;
  const ratio = isRatioQuery(query);
  const groupBy = ratio ? null : query.groupBy;
  const keys =
    groupBy === null
      ? [TOTAL_SERIES_KEY]
      : groupTotals(result, groupBy, traffic).map((entry) => entry.group);
  const byDay = new Map<string, Map<string, DayCell>>();
  for (const row of result.rows) {
    if (row.day === null) continue;
    if (
      groupBy === "origin" &&
      row.group !== null &&
      !originInTraffic(row.group, traffic)
    )
      continue;
    const key = groupBy === null ? TOTAL_SERIES_KEY : (row.group ?? "");
    const cells = byDay.get(row.day) ?? new Map<string, DayCell>();
    const cell = cells.get(key) ?? { count: 0, denominator: 0 };
    cell.count += row.count;
    cell.denominator += row.denominator ?? 0;
    cells.set(key, cell);
    byDay.set(row.day, cells);
  }
  const columns = days.map((day) => {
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
    ratio,
    scale: {
      ...base,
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
