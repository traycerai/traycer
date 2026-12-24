import {
  DEFAULT_FACTORY_DASHBOARD_WIDGETS,
  type FactoryDashboardConfig,
  type FactoryWidget,
} from "@traycer/protocol/host/factory-dashboard";
// Older configurations include the usage panel. Usage has its own task action.
export type DashboardWidgetConfig = Exclude<FactoryWidget, { source: "usage" }>;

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
): readonly DashboardWidgetConfig[] {
  const widgets = config?.effective ?? DEFAULT_FACTORY_DASHBOARD_WIDGETS;
  return widgets
    .filter(
      (widget): widget is DashboardWidgetConfig =>
        widget.source !== "usage" && !widget.layout.hidden,
    )
    .sort((a, b) => a.layout.order - b.layout.order);
}
