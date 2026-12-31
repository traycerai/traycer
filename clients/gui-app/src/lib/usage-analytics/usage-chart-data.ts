import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";
import {
  buildHarnessUsageSeriesScale,
  buildUsageSeriesScale,
  USAGE_SERIES_OTHER_KEY,
  USAGE_SERIES_SLOT_COUNT,
  type UsageSeriesScale,
} from "@/lib/usage-analytics/usage-series-scale";

export type UsageBucket = UsageSummaryResponse["summary"]["buckets"][number];
export const USAGE_METRICS = ["cost", "tokens", "turns"] as const;
export type UsageMetric = (typeof USAGE_METRICS)[number];
export type UsageTokenTotals = UsageBucket["tokens"];

/**
 * Which bucket dimension the daily chart stacks by. The buckets are
 * day×harness×model rows either way - grouping is a client-side fold, so
 * switching needs no second request.
 */
export type UsageChartGroupBy = "harness" | "model";

function bucketSeriesKey(
  bucket: UsageBucket,
  groupBy: UsageChartGroupBy,
): string {
  return groupBy === "harness" ? bucket.harnessId : bucket.model;
}

export interface UsageChartSegment {
  readonly seriesKey: string;
  readonly value: number;
}

export interface UsageChartColumn {
  readonly day: string;
  readonly segments: readonly UsageChartSegment[];
  readonly total: number;
}

/**
 * Sums the four mutually-exclusive token buckets. Takes just the `tokens`
 * shape (not a whole `UsageBucket`) so every row kind that carries it -
 * day×harness×model buckets, per-chat buckets, per-turn rows - can reuse
 * this one arithmetic instead of each row kind growing its own copy.
 */
export function sumTokenTotals(tokens: UsageTokenTotals): number {
  return (
    tokens.uncachedInputTokens +
    tokens.cacheReadInputTokens +
    tokens.cacheCreationTokens +
    tokens.outputTokens
  );
}

export function totalTokensForBucket(bucket: UsageBucket): number {
  return sumTokenTotals(bucket.tokens);
}

export function bucketMetricValue(
  bucket: UsageBucket,
  metric: UsageMetric,
): number {
  if (metric === "turns") return bucket.factCount;
  return metric === "cost" ? bucket.knownCostUsd : totalTokensForBucket(bucket);
}

/**
 * Builds the daily chart’s columns, one segment per series
 * (harness or model per `groupBy`, or "Other" for anything past the
 * slot cap), in the scale's fixed stacking order. `days` drives the
 * x-axis so a day with zero activity still gets a zero-height column instead
 * of compressing the axis. `groupBy` must match the one the `scale` was
 * built with, or every bucket folds into "Other".
 */
export function buildUsageChartColumns(input: {
  readonly days: readonly string[];
  readonly buckets: readonly UsageBucket[];
  readonly scale: UsageSeriesScale;
  readonly metric: UsageMetric;
  readonly groupBy: UsageChartGroupBy;
}): readonly UsageChartColumn[] {
  const { days, buckets, scale, metric, groupBy } = input;
  const seriesIndex = new Set(scale.order);
  const byDay = new Map<string, Map<string, number>>();
  for (const bucket of buckets) {
    const bucketKey = bucketSeriesKey(bucket, groupBy);
    const seriesKey = seriesIndex.has(bucketKey)
      ? bucketKey
      : USAGE_SERIES_OTHER_KEY;
    const perSeries = byDay.get(bucket.day) ?? new Map<string, number>();
    perSeries.set(
      seriesKey,
      (perSeries.get(seriesKey) ?? 0) + bucketMetricValue(bucket, metric),
    );
    byDay.set(bucket.day, perSeries);
  }
  return days.map((day) => {
    const perSeries = byDay.get(day) ?? new Map<string, number>();
    const segments = scale.order.map((seriesKey) => ({
      seriesKey,
      value: perSeries.get(seriesKey) ?? 0,
    }));
    return {
      day,
      segments,
      total: segments.reduce((sum, segment) => sum + segment.value, 0),
    };
  });
}

/**
 * Zeroes out every segment whose series key is in `hiddenSeries` - the
 * legend-chip filter's effect on the stacked chart. Segments stay present in
 * the returned columns (their key, just a `0` value) rather than being
 * removed, so the stack order and the legend's color assignment never shift
 * as a series toggles. Recompute totals to rescale the axis to the
 * visible series.
 */
export function applyUsageSeriesVisibility(
  columns: readonly UsageChartColumn[],
  hiddenSeries: ReadonlySet<string>,
): readonly UsageChartColumn[] {
  if (hiddenSeries.size === 0) return columns;
  return columns.map((column) => {
    const segments = column.segments.map((segment) =>
      hiddenSeries.has(segment.seriesKey) ? { ...segment, value: 0 } : segment,
    );
    return {
      ...column,
      segments,
      total: segments.reduce((sum, segment) => sum + segment.value, 0),
    };
  });
}

/**
 * Series keys ranked by the window's total known cost, descending. This
 * drives SELECTION only - which keys get a palette slot and which fold into
 * "Other" - so "Other" is always the long tail, never whichever series
 * happened to show up late in the window. Ties (most often a run of
 * unpriced series at $0) break on total tokens, then on the key itself, so
 * the ranking is a function of the DATA rather than of the order the host
 * happened to return buckets in.
 *
 * Deliberately NOT the slot order: see `buildUsageSeriesScaleForBuckets`.
 */
export function seriesKeysByTotalCost(
  buckets: readonly UsageBucket[],
  groupBy: UsageChartGroupBy,
): readonly string[] {
  const totals = new Map<string, { costUsd: number; tokens: number }>();
  for (const bucket of buckets) {
    const key = bucketSeriesKey(bucket, groupBy);
    const existing = totals.get(key) ?? { costUsd: 0, tokens: 0 };
    totals.set(key, {
      costUsd: existing.costUsd + bucket.knownCostUsd,
      tokens: existing.tokens + totalTokensForBucket(bucket),
    });
  }
  return [...totals.entries()]
    .sort(
      ([keyA, a], [keyB, b]) =>
        b.costUsd - a.costUsd ||
        b.tokens - a.tokens ||
        keyA.localeCompare(keyB),
    )
    .map(([key]) => key);
}

/**
 * The series scale for a response's buckets under the given grouping, on
 * two SEPARATE axes:
 *
 * - **Selection** is by spend (`seriesKeysByTotalCost`): the top
 *   `USAGE_SERIES_SLOT_COUNT` keys get palette slots and the rest fold into
 *   "Other", so the fold is always the long tail.
 * - **Stable ordering** among the selected keys is alphabetical, which is
 *   independent of the totals. Harness colors then apply fixed brand anchors
 *   and collision-safe preferences; model colors retain positional slots.
 *   A refetch that only changes ranks must preserve colors across the
 *   chart and harness split. The stack can change when a series crosses
 *   the selection cutoff.
 *
 * Overflow keys are appended after the selected ones purely so the chosen
 * scale builder still sees them and emits the "Other" sentinel;
 * their relative order past the cap is immaterial.
 */
export function buildUsageSeriesScaleForBuckets(
  buckets: readonly UsageBucket[],
  groupBy: UsageChartGroupBy,
): UsageSeriesScale {
  const ranked = seriesKeysByTotalCost(buckets, groupBy);
  const selected = [...ranked.slice(0, USAGE_SERIES_SLOT_COUNT)].sort((a, b) =>
    a.localeCompare(b),
  );
  const keysInStableOrder = [
    ...selected,
    ...ranked.slice(USAGE_SERIES_SLOT_COUNT),
  ];
  return groupBy === "harness"
    ? buildHarnessUsageSeriesScale(keysInStableOrder)
    : buildUsageSeriesScale(keysInStableOrder);
}
