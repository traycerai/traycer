import type { BarSeriesOption } from "echarts/charts";
import type {
  GridComponentOption,
  TooltipComponentOption,
} from "echarts/components";
import type { ComposeOption } from "echarts/core";
import type { HostSandboxUsageSummaryResponse } from "@traycer/protocol/host/usage-analytics/schemas";
import { formatDayLabel } from "@/lib/usage-analytics/format-metric-value";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";

export type SandboxDailyCostOption = ComposeOption<
  BarSeriesOption | GridComponentOption | TooltipComponentOption
>;

export interface SandboxDailyCostBar {
  readonly date: string;
  readonly amountMc: number;
  readonly isToday: boolean;
}

export interface SandboxDailyCostPoint {
  readonly date: string;
  readonly settledAmountMc: number;
}

/**
 * Whether the negotiated `host.usage.sandboxSummary` version carries daily
 * totals (`totals.days`) and account single-sandbox reads (`@2.0+`). `null`
 * means no negotiated manifest is registered (e.g. direct unit-test clients).
 */
export function supportsSandboxDailyTotals(
  negotiatedVersion: { readonly major: number } | false | null,
): boolean {
  return (
    negotiatedVersion === null ||
    (negotiatedVersion !== false && negotiatedVersion.major >= 2)
  );
}

/**
 * Confirmed empty summary: complete coverage, no rows, and zero settled total
 * with no daily breakdown points.
 */
export function isSandboxSummaryEmpty(
  summary: HostSandboxUsageSummaryResponse,
): boolean {
  if (summary.coverage !== "complete") return false;
  if (summary.sandboxes.length > 0) return false;
  const totals = summary.totals;
  if (totals === null) return true;
  // Earlier @2 peers send aggregate charges without a daily breakdown.
  return (
    totals.settledAmountMc === 0 &&
    (!Array.isArray(totals.days) || totals.days.length === 0)
  );
}

function dailyPointsMatchTotal(
  points: readonly SandboxDailyCostPoint[],
  totalMc: number | null,
  days: readonly string[],
): boolean {
  if (totalMc === null) return false;
  const inWindow = new Set(days);
  let plottedSum = 0;
  for (const point of points) {
    if (!inWindow.has(point.date)) return false;
    plottedSum += point.settledAmountMc;
  }
  return plottedSum === totalMc;
}

/**
 * True when an account summary carries daily totals usable for the bar chart
 * and accessible table: every daily point falls inside the plotted `days` axis
 * and their sum equals `totals.settledAmountMc`. Rejects upgraded `@1`
 * responses, older servers that omitted `days` on a nonzero total, partial
 * responses whose count is still zero, and out-of-window points, while allowing
 * legitimate `@2` net-zero periods whose same-day offsets collapse to `days: []`.
 */
export function hasUsableDailyTotals(
  summary: HostSandboxUsageSummaryResponse | null,
  days: readonly string[],
  supportsDailyTotals: boolean,
): boolean {
  if (
    !supportsDailyTotals ||
    summary === null ||
    summary.totals === null ||
    !Array.isArray(summary.totals.days)
  ) {
    return false;
  }
  if (summary.coverage === "partial" && summary.totals.sandboxCount === 0) {
    return false;
  }
  return dailyPointsMatchTotal(
    summary.totals.days,
    summary.totals.settledAmountMc,
    days,
  );
}

/**
 * True when a single-sandbox read carries daily charges usable for its chart:
 * every point falls inside `days`, its settled total agrees with the Highest
 * charges row when known, and the daily points sum to that total.
 */
export function hasUsableSandboxDailyTotals(
  entry: HostSandboxUsageSummaryResponse["sandboxes"][number] | null,
  days: readonly string[],
  expectedTotalMc: number | null,
  supportsDailyTotals: boolean,
): boolean {
  if (!supportsDailyTotals || entry === null) return false;
  if (expectedTotalMc !== null && entry.settledAmountMc !== expectedTotalMc) {
    return false;
  }
  return dailyPointsMatchTotal(
    entry.days,
    expectedTotalMc ?? entry.settledAmountMc,
    days,
  );
}

/**
 * One bar for every calendar day in the window, oldest first. Days absent
 * from `dailyTotals` draw at zero so gaps never compress the x-axis.
 */
export function buildSandboxDailyCostBars(
  days: readonly string[],
  dailyTotals: readonly SandboxDailyCostPoint[],
  todayDate: string | null,
): readonly SandboxDailyCostBar[] {
  const byDate = new Map<string, number>();
  for (const point of dailyTotals) {
    byDate.set(
      point.date,
      (byDate.get(point.date) ?? 0) + point.settledAmountMc,
    );
  }
  return days.map((date, index) => ({
    date,
    amountMc: byDate.get(date) ?? 0,
    isToday:
      todayDate !== null ? date === todayDate : index === days.length - 1,
  }));
}

/** Label for one bar in tooltips, axis ticks, and the accessible table. */
export function formatSandboxBarDayLabel(
  bar: Pick<SandboxDailyCostBar, "date" | "isToday">,
): string {
  return bar.isToday ? "Today" : formatDayLabel(bar.date);
}

/**
 * Compact date range for the card subtitle ("Dec 21 – Dec 27", or with years
 * when the window crosses a year boundary).
 */
export function formatSandboxCompactDateRange(days: readonly string[]): string {
  const first = days.at(0);
  const last = days.at(-1);
  if (first === undefined || last === undefined) return "";
  const firstYear = first.split("-").at(0) ?? "";
  const lastYear = last.split("-").at(0) ?? "";
  const from = formatDayLabel(first);
  const to = formatDayLabel(last);
  if (firstYear.length > 0 && lastYear.length > 0 && firstYear !== lastYear) {
    return `${from}, ${firstYear} – ${to}, ${lastYear}`;
  }
  return `${from} – ${to}`;
}

/**
 * Printed amount above a 7-day bar or on a y-axis tick: omits zero bars so
 * empty days do not float "$0" above the baseline, and drops trailing ".00".
 */
export function formatSandboxPrintedBarAmount(amountMc: number): string {
  if (amountMc === 0) return "";
  return formatSandboxMillicredits(amountMc).replace(/\.00$/, "");
}

function formatAxisTickAmount(amountMc: number): string {
  if (amountMc === 0) return "$0";
  return formatSandboxMillicredits(amountMc).replace(/\.00$/, "");
}

const FULL_LABEL_WIDTH = 48;
const DAY_LABEL_WIDTH = 24;
const TODAY_LABEL_WIDTH = 40;

function compactSevenDayLabels(
  bars: readonly SandboxDailyCostBar[],
  slotWidth: number | null,
): readonly string[] {
  const compact = slotWidth !== null && slotWidth > 0 && slotWidth < 44;
  return bars.map((bar, index) => {
    if (bar.isToday) return "Today";
    if (!compact || index === 0) return formatDayLabel(bar.date);
    const prevMonth = bars[index - 1]?.date.slice(0, 7);
    return bar.date.slice(0, 7) === prevMonth
      ? String(Number(bar.date.slice(8)))
      : formatDayLabel(bar.date);
  });
}

function unmeasuredMultiDayLabels(
  bars: readonly SandboxDailyCostBar[],
): readonly string[] {
  const step = Math.max(1, Math.ceil(bars.length / 6));
  return bars.map((bar, index) => {
    if (bar.isToday) return "Today";
    if (index % step !== 0) return "";
    if (bars.length - 1 - index < Math.ceil(step / 2)) return "";
    return formatDayLabel(bar.date);
  });
}

/**
 * X-axis labels under the daily bars. Always keeps "Today" on the final bar
 * when the window ends today, thinning earlier labels on 30/90-day windows or
 * narrow widths so adjacent ticks never collide.
 */
export function sandboxBarAxisLabels(
  bars: readonly SandboxDailyCostBar[],
  slotWidth: number | null,
): readonly string[] {
  if (bars.length === 0) return [];
  if (bars.length <= 7) return compactSevenDayLabels(bars, slotWidth);
  if (slotWidth === null || slotWidth <= 0) {
    return unmeasuredMultiDayLabels(bars);
  }
  const dayAlone = slotWidth < FULL_LABEL_WIDTH;
  const room = dayAlone ? DAY_LABEL_WIDTH : FULL_LABEL_WIDTH;
  const step = Math.max(1, Math.ceil(room / slotWidth));
  const lastIndex = bars.length - 1;
  const lastWidth = bars[lastIndex].isToday
    ? TODAY_LABEL_WIDTH
    : FULL_LABEL_WIDTH;
  const labels = bars.map(() => "");
  let month: string | null = null;
  let shown: { readonly index: number; readonly width: number } | null = null;
  for (let index = 0; index < lastIndex; index += 1) {
    if (index % step !== 0) continue;
    const bar = bars[index];
    const named = bar.date.slice(0, 7);
    const full = !dayAlone || named !== month;
    const width = full ? FULL_LABEL_WIDTH : DAY_LABEL_WIDTH;
    const touchesPrevious =
      shown !== null &&
      (index - shown.index) * slotWidth < (shown.width + width) / 2;
    const touchesLast =
      (lastIndex - index) * slotWidth < (width + lastWidth) / 2;
    if (touchesPrevious || touchesLast) continue;
    month = named;
    shown = { index, width };
    labels[index] = full
      ? formatDayLabel(bar.date)
      : String(Number(bar.date.slice(8)));
  }
  labels[lastIndex] = formatSandboxBarDayLabel(bars[lastIndex]);
  return labels;
}

const TICK_STEPS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10] as const;

function axisUnitMc(longestMc: number): number {
  if (longestMc >= 2000) return 1000;
  if (longestMc >= 200) return 100;
  return 10;
}

function axisStepMc(longestMc: number): number {
  const unit = axisUnitMc(longestMc);
  const units = Math.max(1, longestMc / 2 / unit);
  const scale = 10 ** Math.floor(Math.log10(units));
  const step = TICK_STEPS.map((round) => round * scale).find(
    (round) => round >= units && Number.isInteger(round),
  );
  return (step ?? Math.ceil(units)) * unit;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function tooltipHtml(bar: SandboxDailyCostBar): string {
  const day = escapeHtml(formatSandboxBarDayLabel(bar));
  const amount = escapeHtml(formatSandboxMillicredits(bar.amountMc));
  return (
    `<div style="font-weight:500;margin-bottom:2px">${day}</div>` +
    `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px">` +
    `<span style="display:inline-flex;align-items:center;gap:6px">` +
    `<span style="width:8px;height:8px;border-radius:9999px;background:var(--usage-series-1)"></span>` +
    `Charged</span>` +
    `<span style="font-variant-numeric:tabular-nums;font-weight:500">${amount}</span>` +
    `</div>`
  );
}

/**
 * Single-series daily bar chart option for sandbox charges. Colours are CSS
 * variable references so ECharts' SVG renderer tracks live light/dark theme
 * switches; emphasis pins the same `var(--usage-series-1)` reference so
 * zrender never tries to lift an unparseable CSS variable into `fill:none`.
 */
export function buildSandboxDailyCostOption(input: {
  readonly bars: readonly SandboxDailyCostBar[];
  readonly labels: readonly string[];
  readonly showBarAmounts: boolean;
  readonly fontFamily: string;
}): SandboxDailyCostOption {
  const { bars, labels, showBarAmounts } = input;
  const highest = Math.max(0, ...bars.map((bar) => Math.max(0, bar.amountMc)));
  const lowest = Math.max(0, ...bars.map((bar) => Math.max(0, -bar.amountMc)));
  const step = axisStepMc(Math.max(highest, lowest));
  const yMin = lowest === 0 ? 0 : -Math.ceil(lowest / step) * step;
  const yMax =
    highest === 0 && lowest === 0
      ? step
      : Math.max(step, Math.ceil(highest / step) * step);
  return {
    animationDuration: 250,
    textStyle: { fontFamily: input.fontFamily },
    grid: {
      left: showBarAmounts ? 2 : 6,
      right: showBarAmounts ? 4 : 8,
      top: showBarAmounts ? 22 : 10,
      bottom: 2,
      containLabel: true,
    },
    xAxis: {
      type: "category",
      data: [...labels],
      axisLabel: {
        color: "var(--muted-foreground)",
        fontSize: 11,
        interval: 0,
        // Reserve room below the plot when negative bars print 11px labels 4px beneath yMin.
        margin: showBarAmounts && lowest > 0 ? 22 : 8,
      },
      axisLine: { onZero: false, lineStyle: { color: "var(--border)" } },
      axisTick: { show: false },
    },
    yAxis: {
      type: "value",
      min: yMin,
      max: yMax,
      interval: step,
      axisLabel: showBarAmounts
        ? { show: false }
        : {
            color: "var(--muted-foreground)",
            fontSize: 11,
            formatter: (value: number) => formatAxisTickAmount(value),
          },
      splitLine: showBarAmounts
        ? { show: false }
        : { lineStyle: { color: "var(--border)", opacity: 0.5 } },
    },
    tooltip: {
      trigger: "axis",
      axisPointer: {
        type: "shadow",
        shadowStyle: { color: "var(--foreground)", opacity: 0.05 },
      },
      backgroundColor: "var(--popover)",
      borderColor: "var(--border)",
      textStyle: { color: "var(--popover-foreground)", fontSize: 12 },
      formatter: (params) => {
        const list = Array.isArray(params) ? params : [params];
        const index = list[0]?.dataIndex;
        if (typeof index !== "number") return "";
        const bar = bars.at(index);
        return bar === undefined ? "" : tooltipHtml(bar);
      },
    },
    series: [
      {
        name: "Charged",
        type: "bar",
        color: "var(--usage-series-1)",
        barWidth: showBarAmounts ? "56%" : "72%",
        barMaxWidth: showBarAmounts ? 44 : 20,
        label: {
          show: showBarAmounts,
          position: "top",
          distance: 4,
          color: "var(--muted-foreground)",
          fontSize: 11,
          formatter: (param) => {
            const bar = bars.at(param.dataIndex);
            return bar === undefined
              ? ""
              : formatSandboxPrintedBarAmount(bar.amountMc);
          },
        },
        emphasis: {
          focus: "none",
          itemStyle: { color: "var(--usage-series-1)" },
        },
        data: bars.map((bar) => ({
          value: bar.amountMc,
          label:
            showBarAmounts && bar.amountMc < 0
              ? { position: "bottom" as const }
              : undefined,
          itemStyle: {
            color: bar.amountMc === 0 ? "transparent" : "var(--usage-series-1)",
            borderRadius: bar.amountMc < 0 ? [0, 0, 4, 4] : [4, 4, 0, 0],
          },
        })),
      },
    ],
  };
}
