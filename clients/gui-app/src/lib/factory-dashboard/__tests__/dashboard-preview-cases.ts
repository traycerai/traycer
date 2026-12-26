import type {
  FactoryDashboardPersonEdit,
  FactoryDashboardPreview,
  FactoryDashboardTab,
  FactoryWidgetV2,
} from "@traycer/protocol/host/factory-dashboard";
import { createDashboardChangesHost } from "@/components/factory-dashboard/__tests__/dashboard-changes-fixture";
import { builtInTab } from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import { DASHBOARD_EPIC_ID } from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";

export function widgetOf(tabId: string, widgetId: string): FactoryWidgetV2 {
  const widget = builtInTab(tabId).effective.find(
    (entry) => entry.widgetId === widgetId,
  );
  if (widget === undefined) throw new Error(`no widget ${widgetId}`);
  return widget;
}

export const tokens = widgetOf("usage", "tokens");
export const modelCost = widgetOf("usage", "modelCost");
export const costPerDay = widgetOf("usage", "costPerDay");
export const byAgent = widgetOf("usage", "usageByAgent");
export const deliveries = widgetOf("work", "firstDeliveries");

export const spendByAgent: FactoryWidgetV2 = {
  ...tokens,
  widgetId: "spendByAgent",
  title: "Spend by agent",
  layout: { order: 7, span: 1, hidden: false },
};

export function put(
  tabId: string,
  widget: FactoryWidgetV2,
): FactoryDashboardPersonEdit {
  return { op: "putWidget", tabId, widget };
}

export function narrowed(widget: FactoryWidgetV2): FactoryWidgetV2 {
  return { ...widget, layout: { ...widget.layout, span: 2 } };
}

export function drawnAsBars(widget: FactoryWidgetV2): FactoryWidgetV2 {
  if (widget.source !== "usage") throw new Error("not a usage chart");
  return { ...widget, visualization: "bars" };
}

/** The one line about sandboxes, which opens their list. */
export function sandboxesAsFigure(
  query: Extract<FactoryWidgetV2, { readonly source: "sandboxes" }>["query"],
): FactoryWidgetV2 {
  return {
    widgetId: "machines",
    title: "Machines",
    layout: { order: 8, span: 1, hidden: false },
    source: "sandboxes",
    visualization: "stat",
    query,
  };
}

export function hidden(widget: FactoryWidgetV2): FactoryWidgetV2 {
  return { ...widget, layout: { ...widget.layout, hidden: true } };
}

export function placed(
  widget: FactoryWidgetV2,
  order: number,
): FactoryWidgetV2 {
  return { ...widget, layout: { ...widget.layout, order } };
}

/** The preview the fixture's computer makes of `edits` on `tabs`. */
export async function previewOf(
  tabs: readonly FactoryDashboardTab[],
  edits: readonly FactoryDashboardPersonEdit[],
): Promise<FactoryDashboardPreview> {
  const host = createDashboardChangesHost({ tabs, overrides: {} });
  const request = host.handlers["host.factory.dashboard.request"];
  if (request === undefined) throw new Error("no request handler");
  await request({
    action: "create",
    epicId: DASHBOARD_EPIC_ID,
    operationId: "operation-1",
    about: { kind: "tab", tabId: "usage" },
    note: "change it",
    agentId: "agent-canvas",
  });
  host.preview("request-1", edits);
  return host.dashboard().previews[0];
}
