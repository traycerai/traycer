import type { BarSeriesOption } from "echarts/charts";
import type { GridComponentOption } from "echarts/components";
import type { ComposeOption } from "echarts/core";
import type { UsageChartColumn } from "@/lib/usage-analytics/usage-chart-data";
import type { UsageSeriesScale } from "@/lib/usage-analytics/usage-series-scale";
import { formatDayLabel } from "@/lib/usage-analytics/format-metric-value";

export type DashboardBarOption = ComposeOption<
  BarSeriesOption | GridComponentOption
>;

/** What stands in a figure's place, as `dashboardChartHeight` is a chart's. */
export const STAT_HEIGHT = "min-h-13";

const BAR_HEIGHTS = { half: "h-24", wide: "h-42" } as const;

/** The bars with a one-line legend under them. */
const CHART_HEIGHTS = { half: "h-30", wide: "h-48" } as const;

export type DashboardChartSize = keyof typeof CHART_HEIGHTS;

export function dashboardBarsHeight(size: DashboardChartSize): string {
  return BAR_HEIGHTS[size];
}

/** What stands in a chart's place, while it loads or when it did not. */
export function dashboardChartHeight(size: DashboardChartSize): string {
  return CHART_HEIGHTS[size];
}

/** The bars of a period: one a day, or one a week. */
export interface ChartDays {
  /** Each bar's first day, oldest first. */
  readonly keys: readonly string[];
  /** The bar each day belongs to. */
  readonly keyOf: ReadonlyMap<string, string>;
}

const WEEK_DAYS = 7;

/**
 * Weeks count back from the last day, so the newest bar is always a whole
 * week and any short one is the oldest.
 */
export function chartDays(days: readonly string[], weekly: boolean): ChartDays {
  const length = weekly ? WEEK_DAYS : 1;
  const keys: string[] = [];
  const keyOf = new Map<string, string>();
  const first = days.length % length;
  for (
    let at = first === 0 ? 0 : first - length;
    at < days.length;
    at += length
  ) {
    const bar = days.slice(Math.max(0, at), at + length);
    keys.push(bar[0]);
    for (const day of bar) keyOf.set(day, bar[0]);
  }
  return { keys, keyOf };
}

/** A bar by name, where its values are read out. */
export function barLabel(day: string, weekly: boolean): string {
  return weekly ? `Week of ${formatDayLabel(day)}` : formatDayLabel(day);
}

/** Room a label needs so it does not touch the next one, in pixels. */
const FULL_LABEL_WIDTH = 48;
const DAY_LABEL_WIDTH = 24;

/** About as many weeks as the axis names. */
const WEEK_LABELS = 5;

/**
 * The axis under the bars. Narrow bars name the month once and then the day
 * alone; weeks, and bars narrower than a label, name every few. An empty string is a bar
 * with no label. `slotWidth` is `null` until the chart is laid out.
 */
export function barAxisLabels(
  days: readonly string[],
  slotWidth: number | null,
  weekly: boolean,
): readonly string[] {
  if (slotWidth === null || slotWidth <= 0) return days.map(formatDayLabel);
  const dayAlone = !weekly && slotWidth < FULL_LABEL_WIDTH;
  const room = dayAlone ? DAY_LABEL_WIDTH : FULL_LABEL_WIDTH;
  const step = Math.max(
    Math.ceil(room / slotWidth),
    weekly ? Math.ceil(days.length / WEEK_LABELS) : 1,
  );
  let month: string | null = null;
  let shown: { readonly index: number; readonly width: number } | null = null;
  return days.map((day, index) => {
    if (index % step !== 0) return "";
    const named = day.slice(0, 7);
    const full = !dayAlone || named !== month;
    const width = full ? FULL_LABEL_WIDTH : DAY_LABEL_WIDTH;
    // A month's name is wider than the step was measured for: the label after
    // it is left out where the two would touch.
    if (
      shown !== null &&
      (index - shown.index) * slotWidth < (shown.width + width) / 2
    )
      return "";
    month = named;
    shown = { index, width };
    return full ? formatDayLabel(day) : String(Number(day.slice(8)));
  });
}

const TICK_STEPS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10] as const;

/** How far a bar reaches above zero, or below it: each side stacks alone. */
function barReach(column: UsageChartColumn, side: 1 | -1): number {
  return column.segments.reduce(
    (sum, segment) => sum + Math.max(0, segment.value * side),
    0,
  );
}

/**
 * The step between the axis's lines: none, this and twice this, and as far
 * below as the lowest bar needs. The smallest round step the longest bar fits
 * twice of, in whole `unit`s.
 */
function axisStep(longest: number, unit: number): number {
  const units = Math.max(1, longest / 2 / unit);
  const scale = 10 ** Math.floor(Math.log10(units));
  const step = TICK_STEPS.map((round) => round * scale).find(
    (round) => round >= units && Number.isInteger(round),
  );
  return (step ?? Math.ceil(units)) * unit;
}

/** Rounded where the bar ends, away from zero. */
function barCorners(
  ends: {
    readonly top: string | undefined;
    readonly bottom: string | undefined;
  },
  seriesKey: string,
): number | number[] {
  if (ends.top === seriesKey) return [4, 4, 0, 0];
  return ends.bottom === seriesKey ? [0, 0, 4, 4] : 0;
}

/**
 * Stacked bars. Colours are references to the chart's CSS variables, as in
 * `buildUsageChartOption`, so a theme switch redraws them. The chart draws no
 * highlight of its own: the picked bar is drawn behind it.
 */
export function buildDashboardBarOption(input: {
  readonly columns: readonly UsageChartColumn[];
  readonly scale: UsageSeriesScale;
  readonly labels: readonly string[];
  readonly formatValue: (value: number) => string;
  /** By name, not as a CSS variable: the chart measures its labels with it. */
  readonly fontFamily: string;
}): DashboardBarOption {
  const { columns, scale, labels } = input;
  const whole = columns.every((column) =>
    column.segments.every((segment) => Number.isInteger(segment.value)),
  );
  const highest = Math.max(0, ...columns.map((column) => barReach(column, 1)));
  const lowest = Math.max(0, ...columns.map((column) => barReach(column, -1)));
  const step = axisStep(Math.max(highest, lowest), whole ? 1 : 0.01);
  const ends = columns.map(({ segments }) => ({
    top: segments.filter((segment) => segment.value > 0).at(-1)?.seriesKey,
    bottom: segments.filter((segment) => segment.value < 0).at(-1)?.seriesKey,
  }));
  return {
    animationDuration: 300,
    textStyle: { fontFamily: input.fontFamily },
    grid: { left: 0, right: 0, top: 6, bottom: 2, containLabel: true },
    xAxis: {
      type: "category",
      data: [...labels],
      axisLabel: {
        color: "var(--muted-foreground)",
        fontSize: 12,
        interval: 0,
        margin: 10,
      },
      // The days stay under the plot when bars hang below zero.
      axisLine: { onZero: false, lineStyle: { color: "var(--border)" } },
      axisTick: { show: false },
    },
    yAxis: {
      type: "value",
      min: lowest === 0 ? 0 : -Math.ceil(lowest / step) * step,
      max: (lowest === 0 ? 2 : Math.ceil(highest / step)) * step,
      interval: step,
      axisLabel: {
        color: "var(--muted-foreground)",
        fontSize: 12,
        // The figures carry the asterisk; a scale is no figure.
        formatter: (value: number) =>
          input.formatValue(value).replace(/(\.00)?\*?$/, ""),
      },
      splitLine: { lineStyle: { color: "var(--border)" } },
    },
    series: scale.order.map((seriesKey) => ({
      name: scale.labelFor(seriesKey),
      type: "bar" as const,
      stack: "bars",
      silent: true,
      barWidth: "44%",
      barMaxWidth: 40,
      color: scale.colorVar(seriesKey),
      data: columns.map((column, index) => ({
        // Nothing is no bar: a bar of zero would still draw its edge.
        value:
          column.segments.find((segment) => segment.seriesKey === seriesKey)
            ?.value || null,
        itemStyle: {
          borderColor: "var(--dashboard-surface)",
          borderWidth: 1,
          borderRadius: barCorners(ends[index], seriesKey),
        },
      })),
    })),
  };
}
