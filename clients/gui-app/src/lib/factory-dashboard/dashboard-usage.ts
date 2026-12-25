import { harnessLabel } from "@/components/settings/panels/fallback/fallback-harness-label";
import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";
import type { ChartDays } from "@/lib/factory-dashboard/dashboard-bar-chart";
import {
  calendarAgeDays,
  calendarDay,
} from "@/lib/factory-dashboard/dashboard-period";
import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";
import { seriesTotals } from "@/lib/factory-dashboard/factory-dashboard-chart";
import { USAGE_METRIC_TITLES } from "@/lib/factory-dashboard/factory-dashboard-model";
import {
  formatCount,
  NO_FIGURE,
} from "@/lib/factory-dashboard/factory-metric-value";
import {
  formatUsd,
  servedByScopeNote,
  leftOutTurnsNote,
  usageCostTooltip,
} from "@/lib/usage-analytics/cost-format";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import { formatMetricValue } from "@/lib/usage-analytics/format-metric-value";
import {
  buildUsageSeriesScaleForBuckets,
  seriesKeysByTotalCost,
  totalTokensForBucket,
  type UsageBucket,
  type UsageChartColumn,
} from "@/lib/usage-analytics/usage-chart-data";
import {
  USAGE_SERIES_OTHER_KEY,
  type UsageSeriesScale,
} from "@/lib/usage-analytics/usage-series-scale";
import { buildUsageHarnessSplitRows } from "@/lib/usage-analytics/usage-harness-split";
import {
  buildUsageStatTiles,
  usageCompletenessAbsentNote,
  type UsageStatTiles,
} from "@/lib/usage-analytics/usage-stat-tiles";

type UsageWidgetMetric = DashboardWidgetOf<"usage">["query"]["metric"];
type UsageGroupBy = DashboardWidgetOf<"usage">["query"]["groupBy"];

/** The days a usage answer covers, from its own window. */
export function usageWindowDays(
  window: UsageSummaryResponse["summary"]["window"],
): readonly string[] {
  const last = window.endAtExclusive - 1;
  return lastNCalendarDays(
    calendarAgeDays(
      calendarDay(window.startAtInclusive, window.timezone),
      calendarDay(last, window.timezone),
    ),
    window.timezone,
    last,
  );
}

/** The series a bucket belongs to, before small ones fold together. */
function bucketSeries(bucket: UsageBucket, groupBy: UsageGroupBy): string {
  if (groupBy === null) return TOTAL_SERIES_KEY;
  return groupBy === "harness" ? bucket.harnessId : bucket.model;
}

function bucketValue(bucket: UsageBucket, metric: UsageWidgetMetric): number {
  switch (metric) {
    case "usage.cost":
      return bucket.knownCostUsd;
    case "usage.tokens":
      return totalTokensForBucket(bucket);
    case "usage.turns":
      return bucket.factCount;
    case "usage.output":
      return bucket.tokens.outputTokens;
    case "usage.cacheSavings":
      return bucket.knownCacheSavingsUsd;
  }
}

/** A usage value as text. Every model cost carries its asterisk. */
export function formatUsageMetric(
  value: number,
  metric: UsageWidgetMetric,
): string {
  switch (metric) {
    case "usage.cost":
      return `${formatUsd(value)}*`;
    case "usage.cacheSavings":
      return formatUsd(value);
    case "usage.turns":
      return formatCount(value);
    case "usage.tokens":
    case "usage.output":
      return formatMetricValue(value, "tokens");
  }
}

const TOTAL_SERIES_KEY = "total";

/** What is folded together comes last, however much it adds up to. */
function rankOf(rank: readonly string[], seriesKey: string): number {
  const at = rank.indexOf(seriesKey);
  return at === -1 ? rank.length : at;
}

function usageScale(
  buckets: readonly UsageBucket[],
  metric: UsageWidgetMetric,
  groupBy: UsageGroupBy,
): UsageSeriesScale {
  if (groupBy === null) {
    return {
      order: [TOTAL_SERIES_KEY],
      colorVar: () => "var(--usage-series-1)",
      labelFor: () => USAGE_METRIC_TITLES[metric],
    };
  }
  const named = buildUsageSeriesScaleForBuckets(buckets, groupBy);
  // The largest stacks lowest and is named first; each keeps its colour.
  const rank = seriesKeysByTotalCost(buckets, groupBy);
  const scale: UsageSeriesScale = {
    ...named,
    order: [...named.order].sort((a, b) => rankOf(rank, a) - rankOf(rank, b)),
  };
  if (groupBy === "model") return scale;
  return {
    ...scale,
    labelFor: (seriesKey) =>
      seriesKey === USAGE_SERIES_OTHER_KEY
        ? scale.labelFor(seriesKey)
        : harnessLabel(seriesKey),
  };
}

export interface UsageBars {
  readonly columns: readonly UsageChartColumn[];
  readonly scale: UsageSeriesScale;
  readonly totals: ReadonlyMap<string, number>;
}

/** Usage in bars, one series per harness or model, or one for all of it. */
export function buildUsageBars(input: {
  readonly buckets: readonly UsageBucket[];
  readonly days: ChartDays;
  readonly metric: UsageWidgetMetric;
  readonly groupBy: UsageGroupBy;
}): UsageBars {
  const { buckets, days, metric, groupBy } = input;
  const scale = usageScale(buckets, metric, groupBy);
  const bars = new Map<string, Map<string, number>>();
  for (const bucket of buckets) {
    const bar = days.keyOf.get(bucket.day);
    if (bar === undefined) continue;
    const named = bucketSeries(bucket, groupBy);
    const seriesKey = scale.order.includes(named)
      ? named
      : USAGE_SERIES_OTHER_KEY;
    const values = bars.get(bar) ?? new Map<string, number>();
    values.set(
      seriesKey,
      (values.get(seriesKey) ?? 0) + bucketValue(bucket, metric),
    );
    bars.set(bar, values);
  }
  const columns = days.keys.map((day) => {
    const segments = scale.order.map((seriesKey) => ({
      seriesKey,
      value: bars.get(day)?.get(seriesKey) ?? 0,
    }));
    return {
      day,
      segments,
      total: segments.reduce((sum, segment) => sum + segment.value, 0),
    };
  });
  return { columns, scale, totals: seriesTotals(columns) };
}

export interface UsageStat {
  readonly value: string;
  readonly details: readonly string[];
  /** What else the figure is made of, read on request; `null` for nothing. */
  readonly more: string | null;
}

/** Turns that reported no usage at all. */
function usageGaps(response: UsageSummaryResponse): readonly string[] {
  const absent = usageCompletenessAbsentNote(
    response.summary.usageCompletenessBreakdown,
  );
  return absent === null ? [] : [absent];
}

/** That a figure is of this computer's usage alone, where it is. */
function scopeNotes(response: UsageSummaryResponse): readonly string[] {
  const note = servedByScopeNote(response.servedBy, null);
  return note === null ? [] : [note];
}

/** The task's model cost for the period; unknown is never free. */
export function usageCostFigure(response: UsageSummaryResponse): string {
  const { totals } = response.summary;
  return totals.factCount > 0 && response.coverage.pricedFactCount === 0
    ? NO_FIGURE
    : formatUsageMetric(totals.knownCostUsd, "usage.cost");
}

/** What a cost leaves out: unpriced turns, and other computers' usage. */
export function usageCostGaps(
  response: UsageSummaryResponse,
): readonly string[] {
  return [
    response.coverage.unpricedFactCount === 0
      ? null
      : leftOutTurnsNote(response.coverage.unpricedFactCount, "cost"),
    servedByScopeNote(response.servedBy, null),
  ].filter((note) => note !== null);
}

/** What a chart's bars leave out or add up to, in the figure it shows. */
export function usageChartNotes(
  response: UsageSummaryResponse,
  metric: UsageWidgetMetric,
): readonly string[] {
  const { factCount } = response.summary.totals;
  const scope = scopeNotes(response);
  if (factCount === 0) return scope;
  switch (metric) {
    case "usage.cost":
      return [FULL_RATE_NOTE, ...usageCostGaps(response)];
    case "usage.turns":
      return [
        `${formatCount(factCount)} ${factCount === 1 ? "turn" : "turns"} in this period`,
        ...scope,
      ];
    case "usage.tokens":
    case "usage.output":
      return [...usageGaps(response), ...scope];
    case "usage.cacheSavings":
      return [ESTIMATED_NOTE, ...scope];
  }
}

const FULL_RATE_NOTE = "* if billed at full API rate";
const ESTIMATED_NOTE = "Estimated";

/** Where the cost comes from: list prices, and each harness's share. */
function costBreakdown(response: UsageSummaryResponse): string | null {
  const { totals, buckets } = response.summary;
  if (totals.factCount === 0) return null;
  const rows = buildUsageHarnessSplitRows(buckets);
  const shares = rows
    .map(
      (row) =>
        `${harnessLabel(row.harnessId)} ${String(Math.round(row.shareOfCost * 100))}%`,
    )
    .join(", ");
  return [
    usageCostTooltip(totals, response.coverage),
    ...(rows.length > 1 && totals.knownCostUsd > 0 ? [`${shares}.`] : []),
  ].join(" ");
}

/** The cached tokens behind the share, and the pace on days with usage. */
function tokenBreakdown(tiles: UsageStatTiles): string | null {
  const { perActiveDay } = tiles.processedTokens;
  if (perActiveDay === null) return null;
  const cached = formatMetricValue(
    tiles.cachedInput.cacheReadInputTokens,
    "tokens",
  );
  return `${cached} cached input tokens. ${formatMetricValue(perActiveDay, "tokens")} tokens per active day.`;
}

export function usageStat(
  response: UsageSummaryResponse,
  metric: UsageWidgetMetric,
): UsageStat {
  const { totals, buckets } = response.summary;
  const tiles = buildUsageStatTiles(totals, buckets);
  const scope = scopeNotes(response);
  switch (metric) {
    case "usage.cost":
      return {
        value: usageCostFigure(response),
        details: [FULL_RATE_NOTE, ...usageCostGaps(response)],
        more: costBreakdown(response),
      };
    case "usage.tokens": {
      const cached = tiles.cachedInput.percentOfObservedInput;
      return {
        value: formatUsageMetric(tiles.processedTokens.totalTokens, metric),
        details: [
          ...(cached === null
            ? []
            : [`${String(Math.round(cached))}% of input cached`]),
          ...usageGaps(response),
          ...scope,
        ],
        more: tokenBreakdown(tiles),
      };
    }
    case "usage.turns":
      return {
        value: formatUsageMetric(totals.factCount, metric),
        details: scope,
        more: null,
      };
    case "usage.output": {
      const reasoning = tiles.output.reasoningTokens;
      return {
        value: formatUsageMetric(tiles.output.outputTokens, metric),
        details: [
          ...(reasoning === null
            ? []
            : [`${formatMetricValue(reasoning, "tokens")} reasoning`]),
          ...scope,
        ],
        more: null,
      };
    }
    case "usage.cacheSavings":
      return {
        value: formatUsageMetric(
          tiles.cacheSavings.knownCacheSavingsUsd,
          metric,
        ),
        details: [ESTIMATED_NOTE, ...scope],
        more: null,
      };
  }
}
