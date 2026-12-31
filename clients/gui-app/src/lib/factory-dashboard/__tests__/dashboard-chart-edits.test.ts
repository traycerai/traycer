import type {
  FactoryDashboardTab,
  FactoryWidgetV2,
} from "@traycer/protocol/host/factory-dashboard";
import { describe, expect, it } from "vitest";
import {
  applyEdit,
  builtInTab,
  ownTab,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  hasPinnedChart,
  hideChartEdit,
  moveChartEdit,
  pinChartEdit,
  resizeChartEdit,
  type ChartEdit,
} from "@/lib/factory-dashboard/dashboard-chart-edits";
import { visibleDashboardWidgets } from "@/lib/factory-dashboard/dashboard-tabs";

const usage = builtInTab("usage");
const overview = builtInTab("overview");

function widgetOf(tab: FactoryDashboardTab, widgetId: string): FactoryWidgetV2 {
  const widget = tab.effective.find((entry) => entry.widgetId === widgetId);
  if (widget === undefined) throw new Error(`no widget ${widgetId}`);
  return widget;
}

/** The charts the tab draws once the edit is saved, in order. */
function after(change: ChartEdit): readonly string[] {
  const tabs = change.edits.reduce(applyEdit, [change.tab]);
  return visibleDashboardWidgets(tabs[0]).map((widget) => widget.widgetId);
}

const tokens = widgetOf(usage, "tokens");
/** Usage with its second chart hidden. */
const usageWithoutTokens: FactoryDashboardTab = {
  ...usage,
  effective: usage.effective.map((widget) =>
    widget.widgetId === "tokens"
      ? { ...widget, layout: { ...widget.layout, hidden: true } }
      : widget,
  ),
};

describe("a person's own change to a chart", () => {
  it("hides only that chart", () => {
    expect(after(hideChartEdit(usage, tokens))).toEqual(
      visibleDashboardWidgets(usageWithoutTokens).map(
        (widget) => widget.widgetId,
      ),
    );
  });

  it("resizes that chart and leaves it in place", () => {
    const change = resizeChartEdit(usage, tokens, 2);
    const [saved] = change.edits.reduce(applyEdit, [change.tab]);

    expect(widgetOf(saved, "tokens").layout).toEqual({
      ...tokens.layout,
      span: 2,
    });
    expect(change.edits).toHaveLength(1);
  });

  it.each([
    {
      way: "earlier",
      widgetId: "output",
      by: -1 as const,
      order: ["output", "modelCost"],
    },
    {
      way: "later",
      widgetId: "modelCost",
      by: 1 as const,
      order: ["output", "modelCost"],
    },
  ])(
    "moves a chart one place $way, past a hidden one",
    ({ widgetId, by, order }) => {
      const change = moveChartEdit(usageWithoutTokens, widgetId, by);
      if (change === null) throw new Error("not moved");

      expect(after(change).slice(0, 2)).toEqual(order);
    },
  );

  it("offers no move past either end of the tab", () => {
    expect(moveChartEdit(usage, "modelCost", -1)).toBeNull();
    expect(moveChartEdit(usage, "sandboxes", 1)).toBeNull();
  });

  it("pins a copy to Overview below By agent", () => {
    const change = pinChartEdit(overview, tokens);

    expect(change.tab).toBe(overview);
    expect(after(change)).toEqual([
      "workSummary",
      "usageSummary",
      "byAgent",
      "tokens",
      "recentWork",
    ]);
  });

  it("pins under a new id beside a chart that has the same one", () => {
    const recent = widgetOf(builtInTab("work"), "recentWork");

    expect(after(pinChartEdit(overview, recent))).toEqual([
      "workSummary",
      "usageSummary",
      "byAgent",
      "recentWork-2",
      "recentWork",
    ]);
  });

  it("knows a chart is on Overview already, under whatever id", () => {
    const pinned = { ...tokens, widgetId: "tokens-2" };

    expect(
      hasPinnedChart(ownTab("overview", "Overview", [pinned]), tokens),
    ).toBe(true);
    expect(hasPinnedChart(overview, tokens)).toBe(false);
  });
});
