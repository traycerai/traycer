import type {
  FactoryDashboardPersonEdit,
  FactoryDashboardTab,
  FactoryWidgetV2,
} from "@traycer/protocol/host/factory-dashboard";
import { visibleDashboardWidgets } from "@/lib/factory-dashboard/dashboard-tabs";

/** A person's own change to charts, and the tab whose version it read. */
export interface ChartEdit {
  readonly tab: FactoryDashboardTab;
  readonly edits: readonly FactoryDashboardPersonEdit[];
}

export type ChartSpan = FactoryWidgetV2["layout"]["span"];

/** The chart a pinned one goes under. */
const PINNED_BELOW = "byAgent";

export function hideChartEdit(
  tab: FactoryDashboardTab,
  widget: FactoryWidgetV2,
): ChartEdit {
  return { tab, edits: [putLayout(tab, widget, { hidden: true })] };
}

export function resizeChartEdit(
  tab: FactoryDashboardTab,
  widget: FactoryWidgetV2,
  span: ChartSpan,
): ChartEdit {
  return { tab, edits: [putLayout(tab, widget, { span })] };
}

/** One place earlier or later; `null` at that end of the tab. */
export function moveChartEdit(
  tab: FactoryDashboardTab,
  widgetId: string,
  by: -1 | 1,
): ChartEdit | null {
  const widgets = [...visibleDashboardWidgets(tab)];
  const at = widgets.findIndex((widget) => widget.widgetId === widgetId);
  const to = at + by;
  if (at === -1 || to < 0 || to >= widgets.length) return null;
  const [moved] = widgets.splice(at, 1);
  widgets.splice(to, 0, moved);
  return { tab, edits: inOrder(tab, widgets) };
}

/** Whether the tab shows this very chart already. */
export function hasPinnedChart(
  overview: FactoryDashboardTab,
  widget: FactoryWidgetV2,
): boolean {
  return visibleDashboardWidgets(overview).some(
    (shown) =>
      shown.source === widget.source &&
      shown.title === widget.title &&
      JSON.stringify(shown.query) === JSON.stringify(widget.query),
  );
}

/** A copy of the chart on Overview, below By agent. */
export function pinChartEdit(
  overview: FactoryDashboardTab,
  widget: FactoryWidgetV2,
): ChartEdit {
  const widgets = [...visibleDashboardWidgets(overview)];
  const below = widgets.findIndex((shown) => shown.widgetId === PINNED_BELOW);
  const pinned: FactoryWidgetV2 = {
    ...widget,
    widgetId: freeWidgetId(overview, widget.widgetId),
  };
  widgets.splice(below === -1 ? widgets.length : below + 1, 0, pinned);
  return { tab: overview, edits: inOrder(overview, widgets) };
}

/**
 * The chart's own id while no other chart of the tab has it, else the id with
 * a number, within the longest an id may be.
 */
function freeWidgetId(tab: FactoryDashboardTab, widgetId: string): string {
  const taken = new Set(tab.effective.map((widget) => widget.widgetId));
  if (!taken.has(widgetId)) return widgetId;
  let at = 2;
  while (taken.has(numbered(widgetId, at))) at += 1;
  return numbered(widgetId, at);
}

const WIDGET_ID_MAX = 64;

function numbered(widgetId: string, at: number): string {
  const suffix = `-${String(at)}`;
  return `${widgetId.slice(0, WIDGET_ID_MAX - suffix.length)}${suffix}`;
}

function putLayout(
  tab: FactoryDashboardTab,
  widget: FactoryWidgetV2,
  layout: Partial<FactoryWidgetV2["layout"]>,
): FactoryDashboardPersonEdit {
  return {
    op: "putWidget",
    tabId: tab.tabId,
    widget: { ...widget, layout: { ...widget.layout, ...layout } },
  };
}

/** Only the charts whose place changes, or that the tab does not have yet. */
function inOrder(
  tab: FactoryDashboardTab,
  widgets: readonly FactoryWidgetV2[],
): readonly FactoryDashboardPersonEdit[] {
  const had = new Set(tab.effective.map((widget) => widget.widgetId));
  return widgets.flatMap((widget, order) =>
    widget.layout.order === order && had.has(widget.widgetId)
      ? []
      : [putLayout(tab, widget, { order })],
  );
}
