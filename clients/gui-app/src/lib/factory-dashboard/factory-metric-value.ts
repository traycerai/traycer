import {
  FACTORY_COST_UNITS_PER_USD,
  type FactoryMetric,
  type FactoryMetricQuery,
  type FactoryTraffic,
} from "@traycer/protocol/host/factory-dashboard";
import { formatUsd } from "@/lib/usage-analytics/cost-format";
import { formatMetricValue } from "@/lib/usage-analytics/format-metric-value";

/** What a query counts, and what that is divided by. */
export type FactoryMetricPair = Pick<FactoryMetricQuery, "metric" | "per">;

interface FactoryCounts {
  readonly count: number;
  readonly denominator: number | null;
}

/** What a figure shows when there is nothing to divide by. */
export const NO_FIGURE = "—";

const COUNT_FORMAT = new Intl.NumberFormat("en-US");
const PERCENT_FORMAT = new Intl.NumberFormat("en-US", {
  style: "percent",
  maximumFractionDigits: 1,
});
const PER_UNIT_FORMAT = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
});
/** Below one, two decimals would round a real figure to zero. */
const SMALL_PER_UNIT_FORMAT = new Intl.NumberFormat("en-US", {
  maximumSignificantDigits: 2,
});
/** The same for a cost under a cent, such as the cost of one token. */
const SMALL_PER_UNIT_USD_FORMAT = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumSignificantDigits: 2,
});

export function formatCount(value: number): string {
  return COUNT_FORMAT.format(value);
}

export function formatPercent(fraction: number): string {
  return PERCENT_FORMAT.format(fraction);
}

/** Whether a figure is one count over another: the defect rate, or a pair. */
export function isRatioQuery(query: FactoryMetricPair): boolean {
  return query.per !== null || query.metric === "work.defectRate";
}

/** Cost is counted in fractions of a dollar and read in dollars. */
function inReadingUnits(metric: FactoryMetric, count: number): number {
  return metric === "usage.cost" ? count / FACTORY_COST_UNITS_PER_USD : count;
}

/** The figure's number, in the unit it is read in; `null` with nothing to divide by. */
export function metricValue(
  query: FactoryMetricPair,
  counts: FactoryCounts,
): number | null {
  const count = inReadingUnits(query.metric, counts.count);
  if (!isRatioQuery(query)) return count;
  const { denominator } = counts;
  if (denominator === null || denominator === 0) return null;
  return (
    count /
    (query.per === null ? denominator : inReadingUnits(query.per, denominator))
  );
}

/** A {@link metricValue} as text. A pair reads in its first metric's unit. */
export function formatMetricFigure(
  query: FactoryMetricPair,
  value: number,
): string {
  switch (query.metric) {
    case "usage.cost":
      return query.per !== null && value > 0 && value < 0.01
        ? SMALL_PER_UNIT_USD_FORMAT.format(value)
        : formatUsd(value);
    case "work.defectRate":
      return formatPercent(value);
    default:
      if (query.per !== null && value < 1)
        return SMALL_PER_UNIT_FORMAT.format(value);
      if (query.metric === "usage.tokens")
        return formatMetricValue(value, "tokens");
      return query.per === null
        ? formatCount(value)
        : PER_UNIT_FORMAT.format(value);
  }
}

/** One metric's own count as text: dollars, compact tokens or a whole number. */
export function formatMetricCount(
  metric: FactoryMetric,
  count: number,
): string {
  return formatMetricFigure(
    { metric, per: null },
    inReadingUnits(metric, count),
  );
}

/**
 * A ratio with what it is made of: `2/10 · 20%` for the defect rate,
 * `$328.76 ÷ 11 · $29.89` for a pair.
 */
export function formatRatioParts(
  query: FactoryMetricPair,
  counts: FactoryCounts,
): string {
  const value = metricValue(query, counts);
  if (value === null || counts.denominator === null) return NO_FIGURE;
  const parts =
    query.per === null
      ? `${formatCount(counts.count)}/${formatCount(counts.denominator)}`
      : `${formatMetricCount(query.metric, counts.count)} ÷ ${formatMetricCount(query.per, counts.denominator)}`;
  return `${parts} · ${formatMetricFigure(query, value)}`;
}

interface MetricNoun {
  readonly one: string;
  readonly many: string;
}

const MESSAGE_NOUNS: Readonly<Record<FactoryTraffic, MetricNoun>> = {
  all: { one: "message", many: "messages" },
  external: { one: "external input", many: "external inputs" },
  internal: { one: "internal message", many: "internal messages" },
};

function metricNoun(
  metric: FactoryMetric,
  traffic: FactoryTraffic,
): MetricNoun {
  switch (metric) {
    case "messages.received":
      return MESSAGE_NOUNS[traffic];
    case "work.firstDeliveries":
      return { one: "delivery", many: "deliveries" };
    case "work.iterations":
      return { one: "iteration", many: "iterations" };
    case "work.iteratedItems":
      return { one: "revised item", many: "revised items" };
    case "work.defectRate":
      return { one: "item with a defect", many: "items with a defect" };
    case "work.openDefects":
      return { one: "open defect", many: "open defects" };
    case "usage.cost":
      return { one: "dollar of model cost", many: "model cost" };
    case "usage.tokens":
      return { one: "token", many: "tokens" };
    case "usage.turns":
      return { one: "turn", many: "turns" };
  }
}

/** The metric a title divides by, in the singular: "delivery", "turn". */
export function denominatorNoun(
  metric: FactoryMetric,
  traffic: FactoryTraffic,
): string {
  return metricNoun(metric, traffic).one;
}

/** One side of a pair in words: `$328.76 model cost`, `11 deliveries`. */
export function describeSide(
  metric: FactoryMetric,
  count: number,
  traffic: FactoryTraffic,
): string {
  const noun = metricNoun(metric, traffic);
  // An amount of money takes its noun whole, whatever the amount.
  const word = metric !== "usage.cost" && count === 1 ? noun.one : noun.many;
  return `${formatMetricCount(metric, count)} ${word}`;
}

/** Why a ratio has no figure: nothing of what it divides by. */
export function noDenominatorCopy(
  query: FactoryMetricPair,
  traffic: FactoryTraffic,
): string {
  const denominator = query.per ?? "work.firstDeliveries";
  return `No ${metricNoun(denominator, traffic).many} in this period`;
}
