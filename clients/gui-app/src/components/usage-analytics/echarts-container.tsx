import { useEffect, useRef, type ReactNode } from "react";
import { BarChart, CustomChart, LineChart } from "echarts/charts";
import type { CustomSeriesOption } from "echarts/charts";
import {
  GridComponent,
  MarkAreaComponent,
  TooltipComponent,
} from "echarts/components";
import * as echarts from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import type { EChartsType } from "echarts/core";
import type { DashboardBarOption } from "@/lib/factory-dashboard/dashboard-bar-chart";
import type { SandboxDailyCostOption } from "@/lib/usage-analytics/sandbox-daily-cost-chart";
import type { UsageChartOption } from "@/lib/usage-analytics/usage-chart-option";

// Tree-shaken registration: only the pieces the usage chart draws with. The
// SVG renderer is load-bearing, not a preference - the palette reaches the
// chart as CSS `var(...)` strings that only resolve because they end up in
// DOM attributes (see `buildUsageChartOption`).
echarts.use([
  BarChart,
  LineChart,
  CustomChart,
  GridComponent,
  MarkAreaComponent,
  TooltipComponent,
  SVGRenderer,
]);

export interface EChartsContainerProps {
  readonly option:
    | UsageChartOption
    | DashboardBarOption
    | SandboxDailyCostOption;
  readonly className: string;
  /** The chart is a single opaque graphic to assistive tech - name it. */
  readonly ariaLabel: string;
  readonly testId: string;
  readonly onGridRect?: (rect: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) => void;
}

/**
 * Imperative ECharts lifecycle behind a plain div: init once, `setOption`
 * per option change, resize with the container, dispose on unmount. Every
 * usage surface renders charts through this one wrapper so the
 * renderer/theming decisions live in exactly one place.
 */
export function EChartsContainer(props: EChartsContainerProps): ReactNode {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<EChartsType | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    const chart = echarts.init(container, null, { renderer: "svg" });
    chartRef.current = chart;
    // The container mounts before layout settles (and at 0×0 inside a
    // just-opening dialog); the observer's initial callback delivers the
    // real size, and later ones track panel/window resizes.
    const observer = new ResizeObserver(() => {
      // Drawn at no width while it is hidden, a chart shows again with bars
      // left over from that drawing.
      if (container.clientWidth > 0) chart.resize();
    });
    observer.observe(container);
    return () => {
      observer.disconnect();
      chartRef.current = null;
      chart.dispose();
    };
  }, []);

  // Runs after the init effect on mount (declaration order), then alone on
  // every option change. `notMerge` so a window/metric switch REPLACES the
  // option - merged leftovers from the previous shape (an extra series, a
  // stale formatter closure) are exactly the bugs merging invites.
  useEffect(() => {
    const chart = chartRef.current;
    if (chart === null) return;
    const onGridRect = props.onGridRect;
    if (onGridRect === undefined) {
      chart.setOption(props.option, { notMerge: true });
      return;
    }
    // A custom series receives the grid after ECharts has laid out its axis
    // labels. It contributes no data to either scale and draws nothing.
    const gridProbe: CustomSeriesOption = {
      type: "custom",
      silent: true,
      tooltip: { show: false },
      encode: { x: -1, y: -1 },
      data: [0],
      renderItem: (params) => {
        const rect = params.coordSys;
        if (
          rect.type === "cartesian2d" &&
          "x" in rect &&
          typeof rect.x === "number" &&
          "y" in rect &&
          typeof rect.y === "number" &&
          "width" in rect &&
          typeof rect.width === "number" &&
          "height" in rect &&
          typeof rect.height === "number"
        )
          onGridRect({
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
          });
        return null;
      },
    };
    const series = props.option.series;
    const existingSeries = Array.isArray(series) ? series : [series];
    chart.setOption(
      {
        ...props.option,
        series: [
          ...existingSeries.filter((entry) => entry !== undefined),
          gridProbe,
        ],
      },
      { notMerge: true },
    );
  }, [props.option, props.onGridRect]);

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={props.ariaLabel}
      data-testid={props.testId}
      className={props.className}
    />
  );
}
