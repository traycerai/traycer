import {
  DEFAULT_FACTORY_DASHBOARD_WIDGETS,
  type FactoryDashboardConfig,
  type FactoryWidget,
} from "@traycer/protocol/host/factory-dashboard";
import {
  usageMetricOfWidget,
  type FactoryUsageWidget,
} from "@/lib/factory-dashboard/factory-dashboard-model";
import type {
  UsageChartGroupBy,
  UsageMetric,
} from "@/lib/usage-analytics/usage-chart-data";

/** Stated on every usage figure while a work label filter is on. */
export const USAGE_SCOPE_NOTE = "Label filters don't apply to usage.";

/** Where the task's full usage panel opens below a usage widget. */
export const USAGE_BREAKDOWNS_ID = "factory-usage-breakdowns";

/**
 * Columns a widget takes in the dashboard's four-column grid. The grid folds
 * on the dialog body's container width, so a half or quarter widget takes the
 * full row on a phone sheet rather than squeezing its numbers.
 */
const SPAN_CLASSES: Readonly<Record<1 | 2 | 4, string>> = {
  1: "col-span-4 @min-[28rem]:col-span-2 @min-[40rem]:col-span-1",
  2: "col-span-4 @min-[40rem]:col-span-2",
  4: "col-span-4",
};

export function factoryWidgetSpanClass(span: 1 | 2 | 4): string {
  return SPAN_CLASSES[span];
}

/**
 * The widgets a dashboard draws, in layout order. A task whose
 * configuration cannot be read draws the defaults every task inherits.
 */
export function visibleFactoryWidgets(
  config: FactoryDashboardConfig | null,
): readonly FactoryWidget[] {
  const widgets = config?.effective ?? DEFAULT_FACTORY_DASHBOARD_WIDGETS;
  return widgets
    .filter((widget) => !widget.layout.hidden)
    .sort((a, b) => a.layout.order - b.layout.order);
}

/** The usage widget the task's usage panel stands for: the first one shown. */
export function primaryUsageWidget(
  widgets: readonly FactoryWidget[],
): FactoryUsageWidget | null {
  for (const widget of widgets) {
    if (widget.source === "usage") return widget;
  }
  return null;
}

/**
 * Whether the task's usage widget is drawn as the full usage panel itself.
 * The daily chart is: the panel is that chart with its breakdowns. Any other
 * visualization draws its own figure and opens the panel on request.
 */
export function drawsUsagePanel(widget: FactoryUsageWidget): boolean {
  return widget.visualization === "timeseries";
}

export interface UsagePanelView {
  readonly metric: UsageMetric;
  readonly chartGroupBy: UsageChartGroupBy;
  /** The full usage panel is on screen: what the image export captures. */
  readonly shown: boolean;
}

/**
 * How the task's usage panel opens: on the metric and grouping its usage
 * widget names until the person picks another, and whether it is on screen.
 * `work` is `null` where the host serves no work dashboard, which leaves the
 * panel as the whole dialog.
 */
export function usagePanelView(input: {
  readonly work: {
    readonly usageWidget: FactoryUsageWidget | null;
    readonly usageBreakdownsOpen: boolean;
  } | null;
  readonly metricChoice: UsageMetric | null;
  readonly chartGroupByChoice: UsageChartGroupBy | null;
}): UsagePanelView {
  const widget = input.work?.usageWidget ?? null;
  const configured =
    widget === null
      ? { metric: "cost" as const, chartGroupBy: "harness" as const }
      : {
          metric: usageMetricOfWidget(widget),
          chartGroupBy: widget.query.groupBy ?? "harness",
        };
  return {
    metric: input.metricChoice ?? configured.metric,
    chartGroupBy: input.chartGroupByChoice ?? configured.chartGroupBy,
    shown: usagePanelShown(input.work, widget),
  };
}

function usagePanelShown(
  work: { readonly usageBreakdownsOpen: boolean } | null,
  widget: FactoryUsageWidget | null,
): boolean {
  if (work === null) return true;
  if (widget === null) return false;
  return drawsUsagePanel(widget) || work.usageBreakdownsOpen;
}

/**
 * The dialog's heading. `work` is `null` where the host serves no work
 * dashboard; the work dashboard names its task's kind once that is read.
 */
export function usageDialogCopy(
  work: {
    readonly config: Pick<FactoryDashboardConfig, "kind"> | null;
  } | null,
): { readonly title: string; readonly description: string } {
  if (work === null) {
    return {
      title: "Usage",
      description: "Cost and token usage for this task.",
    };
  }
  const kind = work.config?.kind === "factory" ? "factory" : "task";
  return {
    title: "Work and usage",
    description: `Inputs, deliveries and usage for this ${kind}.`,
  };
}
