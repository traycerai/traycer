import { describe, expect, it } from "vitest";
import {
  BUILT_IN_TABS,
  builtInTab,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  dashboardRowTabs,
  previewCounts,
  previewMarks,
  previewSentence,
} from "@/lib/factory-dashboard/dashboard-preview";
import {
  tokens,
  modelCost,
  costPerDay,
  deliveries,
  spendByAgent,
  put,
  narrowed,
  hidden,
  placed,
  previewOf,
} from "@/lib/factory-dashboard/__tests__/dashboard-preview-cases";

describe("what a preview marks and counts", () => {
  it("leaves out a chart that only makes room for another", async () => {
    const later = builtInTab("usage").effective.filter(
      (widget) => widget.layout.order >= tokens.layout.order,
    );
    const preview = await previewOf(BUILT_IN_TABS, [
      put("usage", { ...spendByAgent, layout: tokens.layout }),
      ...later.map((widget) =>
        put("usage", placed(widget, widget.layout.order + 1)),
      ),
    ]);

    expect(
      previewSentence({ preview, tabs: BUILT_IN_TABS, openTabId: "usage" }),
    ).toBe("Adds “Spend by agent”.");
    expect([...previewMarks(preview, BUILT_IN_TABS, "usage")]).toEqual([
      ["spendByAgent", "new"],
    ]);
  });

  it("says once that the charts stand in another order", async () => {
    const preview = await previewOf(BUILT_IN_TABS, [
      put("usage", placed(modelCost, 1)),
      put("usage", placed(tokens, 0)),
    ]);

    expect(
      previewSentence({ preview, tabs: BUILT_IN_TABS, openTabId: "usage" }),
    ).toBe("Reorders the charts.");
    expect(previewMarks(preview, BUILT_IN_TABS, "usage").size).toBe(0);
  });

  it("goes by the last of two edits of one chart", async () => {
    const preview = await previewOf(BUILT_IN_TABS, [
      put("usage", narrowed(costPerDay)),
      put("usage", { ...costPerDay, title: "Daily cost" }),
    ]);

    expect(
      previewSentence({ preview, tabs: BUILT_IN_TABS, openTabId: "usage" }),
    ).toBe("Renames “Est. model cost per day by harness” to “Daily cost”.");
    expect(previewCounts(preview, BUILT_IN_TABS)).toBe("1 chart changed");
  });

  it("marks each tab's own charts and counts the same ones", async () => {
    const preview = await previewOf(BUILT_IN_TABS, [
      put("usage", spendByAgent),
      put("usage", narrowed(costPerDay)),
      put("usage", { ...modelCost, title: "Spend" }),
      put("work", hidden(deliveries)),
    ]);

    expect(
      Object.fromEntries(previewMarks(preview, BUILT_IN_TABS, "usage")),
    ).toEqual({
      spendByAgent: "new",
      costPerDay: "narrower",
      modelCost: "changed",
    });
    expect(
      Object.fromEntries(previewMarks(preview, BUILT_IN_TABS, "work")),
    ).toEqual({ firstDeliveries: "hidden" });
    expect(previewCounts(preview, BUILT_IN_TABS)).toBe(
      "1 chart added, 1 made narrower, 1 changed, 1 hidden",
    );
  });
});

describe("the tab row while a preview waits", () => {
  it("shows a touched tab as it would look, a chart it hides still drawn", async () => {
    const preview = await previewOf(BUILT_IN_TABS, [
      put("usage", spendByAgent),
      put("usage", hidden(tokens)),
    ]);

    const usage = dashboardRowTabs({
      tabs: [...BUILT_IN_TABS],
      previews: [preview],
    })[2];

    const drawn = usage.tab.effective
      .filter((widget) => !widget.layout.hidden)
      .map((widget) => widget.widgetId);
    expect(drawn).toContain("spendByAgent");
    expect(drawn).toContain("tokens");
    expect(usage).toMatchObject({ preview, removed: false, saved: true });
  });

  it("adds a new tab at the end and keeps a removed one in its place", async () => {
    const preview = await previewOf(BUILT_IN_TABS, [
      { op: "removeTab", tabId: "work" },
      {
        op: "addTab",
        tabId: "spend",
        title: "Spend",
        widgets: [tokens],
        copyOf: null,
      },
    ]);

    const row = dashboardRowTabs({
      tabs: [...BUILT_IN_TABS],
      previews: [preview],
    });

    expect(
      row.map(({ tab, removed, saved }) => [tab.tabId, removed, saved]),
    ).toEqual([
      ["overview", false, true],
      ["work", true, true],
      ["usage", false, true],
      ["spend", false, false],
    ]);
    expect(row[1].tab.effective).toEqual(builtInTab("work").effective);
  });
});
