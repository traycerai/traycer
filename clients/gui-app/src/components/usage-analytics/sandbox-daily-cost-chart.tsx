import { useCallback, useMemo, useState, type ReactNode } from "react";
import { EChartsContainer } from "@/components/usage-analytics/echarts-container";
import {
  buildSandboxDailyCostBars,
  buildSandboxDailyCostOption,
  formatSandboxBarDayLabel,
  sandboxBarAxisLabels,
  type SandboxDailyCostPoint,
} from "@/lib/usage-analytics/sandbox-daily-cost-chart";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import { cn } from "@/lib/utils";

const CHART_HEIGHTS = {
  compact: "min-h-36 flex-1",
  wide: "h-52",
} as const;

export type SandboxDailyCostChartSize = keyof typeof CHART_HEIGHTS;

export interface SandboxDailyCostChartProps {
  readonly days: readonly string[];
  readonly dailyTotals: readonly SandboxDailyCostPoint[];
  /** Viewer's local today (`YYYY-MM-DD`), or `null` to label the last bar "Today". */
  readonly todayDate: string | null;
  readonly caption: string;
  readonly size: SandboxDailyCostChartSize;
  readonly testId: string;
}

/**
 * One bar per local day for sandbox charges. Shared by Settings › Sandboxes
 * (compact half-card) and Settings › Usage › Sandboxes (wide panel and
 * selected-sandbox breakdown). Prints amounts directly above bars at 7 days
 * and moves them to hover tooltips + the accessible table at 30 and 90 days.
 */
export function SandboxDailyCostChart(
  props: SandboxDailyCostChartProps,
): ReactNode {
  const { days, dailyTotals, todayDate, caption, size, testId } = props;
  const [plotWidth, setPlotWidth] = useState<number | null>(null);
  const [fontFamily] = useState(
    () => getComputedStyle(document.body).fontFamily,
  );
  const onGridRect = useCallback((rect: { readonly width: number }) => {
    const next = Math.round(rect.width);
    setPlotWidth((current) => (current === next ? current : next));
  }, []);
  const bars = useMemo(
    () => buildSandboxDailyCostBars(days, dailyTotals, todayDate),
    [days, dailyTotals, todayDate],
  );
  const slotWidth =
    plotWidth === null || bars.length === 0 ? null : plotWidth / bars.length;
  const showBarAmounts = bars.length <= 7;
  const option = useMemo(
    () =>
      buildSandboxDailyCostOption({
        bars,
        labels: sandboxBarAxisLabels(bars, slotWidth),
        showBarAmounts,
        fontFamily,
      }),
    [bars, slotWidth, showBarAmounts, fontFamily],
  );
  return (
    <div
      className={cn(
        "usage-chart-root flex w-full flex-col",
        size === "compact" && "min-h-36 flex-1",
      )}
      data-testid={testId}
    >
      <EChartsContainer
        option={option}
        className={cn(CHART_HEIGHTS[size], "w-full")}
        ariaLabel={caption}
        testId={`${testId}-canvas`}
        onGridRect={onGridRect}
      />
      <table className="sr-only" data-testid={`${testId}-table`}>
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Charged</th>
          </tr>
        </thead>
        <tbody>
          {bars.map((bar) => (
            <tr key={bar.date}>
              <td>{formatSandboxBarDayLabel(bar)}</td>
              <td>{formatSandboxMillicredits(bar.amountMc)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
