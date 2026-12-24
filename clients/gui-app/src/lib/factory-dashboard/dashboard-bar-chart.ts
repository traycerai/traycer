import type { BarSeriesOption } from "echarts/charts";
import type { GridComponentOption } from "echarts/components";
import type { ComposeOption } from "echarts/core";
import type { UsageChartColumn } from "@/lib/usage-analytics/usage-chart-data";
import type { UsageSeriesScale } from "@/lib/usage-analytics/usage-series-scale";
import { formatDayLabel } from "@/lib/usage-analytics/format-metric-value";

export type DashboardBarOption = ComposeOption<
  BarSeriesOption | GridComponentOption
>;

const CHART_HEIGHTS = { half: "h-28", wide: "h-44" } as const;

export type DashboardChartSize = keyof typeof CHART_HEIGHTS;

/** The chart's box, which what stands in its place while it loads keeps. */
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

/**
 * The axis under the bars. Narrow bars name the month once and then the day
 * alone; bars narrower than a label name every few. An empty string is a bar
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
  const step = Math.max(1, Math.ceil(room / slotWidth));
  let month: string | null = null;
  return days.map((day, index) => {
    if (index % step !== 0) return "";
    const named = day.slice(0, 7);
    const full = !dayAlone || named !== month;
    month = named;
    return full ? formatDayLabel(day) : String(Number(day.slice(8)));
  });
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
}): DashboardBarOption {
  const { columns, scale, labels } = input;
  const whole = columns.every((column) =>
    column.segments.every((segment) => Number.isInteger(segment.value)),
  );
  const tops = columns.map(
    (column) =>
      column.segments.filter((segment) => segment.value > 0).at(-1)?.seriesKey,
  );
  return {
    animationDuration: 300,
    grid: { left: 0, right: 0, top: 8, bottom: 0, containLabel: true },
    xAxis: {
      type: "category",
      data: [...labels],
      axisLabel: {
        color: "var(--muted-foreground)",
        fontSize: 12,
        interval: 0,
        margin: 10,
      },
      axisLine: { lineStyle: { color: "var(--border)" } },
      axisTick: { show: false },
    },
    yAxis: {
      type: "value",
      splitNumber: 2,
      minInterval: whole ? 1 : 0,
      axisLabel: {
        color: "var(--muted-foreground)",
        fontSize: 12,
        formatter: (value: number) =>
          input.formatValue(value).replace(/\.00$/, ""),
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
        value:
          column.segments.find((segment) => segment.seriesKey === seriesKey)
            ?.value ?? null,
        itemStyle: {
          borderColor: "var(--dashboard-surface)",
          borderWidth: 1,
          borderRadius: tops[index] === seriesKey ? [4, 4, 0, 0] : 0,
        },
      })),
    })),
  };
}
