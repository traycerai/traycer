import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  FactoryCustomMetricDefinition,
  FactoryCustomMetricPoint,
  FactoryCustomMetricWidget,
  HostFactoryMetricsCustomResponse,
} from "@traycer/protocol/host/factory-dashboard";
import {
  factoryWidgetTitle,
  workLabelDisplay,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import {
  formatCount,
  formatPercent,
  NO_FIGURE,
} from "@/lib/factory-dashboard/factory-metric-value";
import { formatChangeTime } from "@/lib/factory-dashboard/factory-work-history";
import { chartDays } from "@/lib/factory-dashboard/dashboard-bar-chart";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import type { UsageChartColumn } from "@/lib/usage-analytics/usage-chart-data";
import {
  buildUsageSeriesScale,
  type UsageSeriesScale,
} from "@/lib/usage-analytics/usage-series-scale";

const DECIMAL_FORMAT = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
});

/**
 * A refusal the widget states instead of offering Retry: a deployment that
 * records no metrics or a host without the method, a pinned version this
 * task has no definition for, a label filter the version has no dimension
 * for, or a task the cloud does not hold (kept on this computer only) or the
 * viewer may not read. `null` for anything a retry may clear.
 */
export function customRefusalCopy(
  error: HostRpcError,
  widget: FactoryCustomMetricWidget,
): string | null {
  const { name, version } = widget.query;
  switch (error.code) {
    case "E_FACTORY_METRICS_NOT_OFFERED":
    case "E_HOST_UNSUPPORTED":
      return "Not available here yet.";
    case "E_FACTORY_METRIC_NOT_FOUND":
      return `No metric ${name} v${String(version)} in this task.`;
    case "E_INVALID_ARGUMENT":
      return `This widget filters ${name} v${String(version)} by a label it doesn't have.`;
    case "FORBIDDEN":
      return "Not available for this task.";
    default:
      return null;
  }
}

function plural(count: number, one: string, many: string): string {
  return `${formatCount(count)} ${count === 1 ? one : many}`;
}

/** A value in its definition's terms: a ratio as a percent, else with its unit. */
function formatCustomValue(
  definition: FactoryCustomMetricDefinition,
  value: number,
): string {
  if (definition.kind === "ratio") return formatPercent(value);
  const number =
    definition.kind === "count"
      ? formatCount(value)
      : DECIMAL_FORMAT.format(value);
  return definition.unit.length === 0 ? number : `${number} ${definition.unit}`;
}

const KIND_SUMMARIES: Readonly<
  Record<FactoryCustomMetricDefinition["kind"], string>
> = {
  count: "Count: the sum of observations",
  gauge: "Gauge: the latest observation",
  duration: "Duration: the mean of observations",
  ratio: "Ratio: summed numerators over summed denominators",
};

/**
 * What the definition says the figure is, for the widget's "About" region:
 * the version the widget is pinned to, how observations combine, the unit
 * and the labels observations may carry.
 */
export function customDefinitionFacts(
  definition: FactoryCustomMetricDefinition,
): readonly string[] {
  return [
    `${definition.name}, version ${String(definition.version)}`,
    KIND_SUMMARIES[definition.kind],
    ...(definition.unit.length === 0 ? [] : [`Unit: ${definition.unit}`]),
    definition.dimensions.length === 0
      ? "No labels"
      : `Labels: ${definition.dimensions.join(", ")}`,
  ];
}

/** When the metric was last reported, for the "About" region. */
export function customLastObserved(
  response: HostFactoryMetricsCustomResponse,
): string {
  return response.lastObservedAt === null
    ? "Nothing reported in this period"
    : `Last reported ${formatChangeTime(response.lastObservedAt)}`;
}

/** Whether nobody reported anything in the period. */
export function customIsEmpty(
  response: HostFactoryMetricsCustomResponse,
): boolean {
  return response.points.every((point) => point.value === null);
}

/** The definition's target, and whether `value` meets it. */
interface CustomTargetView {
  readonly label: string;
  /** `null` when there is no figure to judge. */
  readonly met: boolean | null;
}

export function customTargetView(
  definition: FactoryCustomMetricDefinition,
  value: number | null,
): CustomTargetView | null {
  const { target } = definition;
  if (target === null) return null;
  const goal = formatCustomValue(definition, target.value);
  const label =
    target.direction === "at_least"
      ? `Target at least ${goal}`
      : `Target at most ${goal}`;
  if (value === null) return { label, met: null };
  const met =
    target.direction === "at_least"
      ? value >= target.value
      : value <= target.value;
  return { label, met };
}

/** The period's figure: the single total point, `null` with no observations. */
export function customTotalValue(
  response: HostFactoryMetricsCustomResponse,
): number | null {
  return response.points.find((point) => point.dayIndex === 0)?.value ?? null;
}

function ratioParts(point: FactoryCustomMetricPoint): string | null {
  if (point.value === null || point.denominator === null) return null;
  const numerator = point.value * point.denominator;
  return `${DECIMAL_FORMAT.format(numerator)}/${DECIMAL_FORMAT.format(point.denominator)}`;
}

interface CustomStatFigure {
  readonly value: string;
  readonly detail: string;
}

export function customStatFigure(
  response: HostFactoryMetricsCustomResponse,
): CustomStatFigure {
  const { definition } = response;
  const point = response.points.find((entry) => entry.dayIndex === 0);
  if (point === undefined || point.value === null) {
    return { value: NO_FIGURE, detail: "No data in this period" };
  }
  const samples = plural(point.samples, "observation", "observations");
  const parts = definition.kind === "ratio" ? ratioParts(point) : null;
  return {
    value: formatCustomValue(definition, point.value),
    detail: parts === null ? samples : `${parts} · ${samples}`,
  };
}

/**
 * Whose figure it is and what it measures, in the definition's own words. The
 * first line stands whatever else is known, and a copied image carries it.
 */
export function customWidgetNotes(
  widget: FactoryCustomMetricWidget,
  response: HostFactoryMetricsCustomResponse | undefined,
): readonly string[] {
  const { labels } = widget.query;
  const about = response?.definition.description.trim() ?? "";
  const sentence = about === "" || /[.!?]$/.test(about) ? about : `${about}.`;
  return [
    `${sentence} Reported by agents.`.trim(),
    ...(labels === null
      ? []
      : [`Only ${labels.map(workLabelDisplay).join(" and ")}.`]),
    ...(response?.lagging === true ? ["Counts are catching up."] : []),
  ];
}

const CUSTOM_SERIES_KEY = "value";

/** Neutral: the other colours each mean a kind of work, a harness or a model. */
const CUSTOM_SERIES_COLOR = "var(--usage-series-other)";

interface CustomChart {
  readonly columns: readonly UsageChartColumn[];
  readonly scale: UsageSeriesScale;
  readonly formatValue: (value: number) => string;
}

/**
 * One bar's value from its days, as the definition combines observations: a
 * count adds up, a gauge keeps the latest, a duration is the mean over every
 * observation, and a ratio divides the summed sides.
 */
function combinedValue(
  definition: FactoryCustomMetricDefinition,
  points: readonly FactoryCustomMetricPoint[],
): number | null {
  const known = points.flatMap((point) =>
    point.value === null ? [] : [{ ...point, value: point.value }],
  );
  if (known.length === 0) return null;
  const weighted = (weight: (point: (typeof known)[number]) => number) => {
    const total = known.reduce((sum, point) => sum + weight(point), 0);
    if (total === 0) return null;
    return (
      known.reduce((sum, point) => sum + point.value * weight(point), 0) / total
    );
  };
  switch (definition.kind) {
    case "count":
      return known.reduce((sum, point) => sum + point.value, 0);
    case "gauge":
      return known.reduce((latest, point) =>
        point.dayIndex > latest.dayIndex ? point : latest,
      ).value;
    case "duration":
      return weighted((point) => point.samples);
    case "ratio":
      return weighted((point) => point.denominator ?? 0);
  }
}

/**
 * The bars of a custom timeseries, anchored on the response's window. A bar
 * without observations is a gap for every kind: a published zero says the
 * Monitor ran, a gap says nothing is known. The axis has no floor, so a
 * gauge below zero is drawn below it.
 */
export function buildCustomChart(input: {
  readonly widget: FactoryCustomMetricWidget;
  readonly response: HostFactoryMetricsCustomResponse;
  readonly weekly: boolean;
}): CustomChart {
  const { definition, points, window } = input.response;
  const days = lastNCalendarDays(
    window.windowDays,
    window.timezone,
    window.endAtExclusive - 1,
  );
  const { keys, keyOf } = chartDays(days, input.weekly);
  const byBar = new Map<string, FactoryCustomMetricPoint[]>();
  for (const point of points) {
    const day = days.at(point.dayIndex);
    const key = day === undefined ? undefined : keyOf.get(day);
    if (key === undefined) continue;
    const held = byBar.get(key) ?? [];
    held.push(point);
    byBar.set(key, held);
  }
  const columns = keys.map((day) => {
    const value = combinedValue(definition, byBar.get(day) ?? []);
    const segments =
      value === null ? [] : [{ seriesKey: CUSTOM_SERIES_KEY, value }];
    return { day, segments, total: value ?? 0 };
  });
  const title = factoryWidgetTitle(input.widget, "all");
  return {
    columns,
    scale: {
      ...buildUsageSeriesScale([CUSTOM_SERIES_KEY]),
      colorVar: () => CUSTOM_SERIES_COLOR,
      labelFor: () => title,
    },
    formatValue: (value) => formatCustomValue(definition, value),
  };
}
