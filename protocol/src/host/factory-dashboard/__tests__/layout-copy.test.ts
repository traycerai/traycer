import { describe, expect, it } from "vitest";
import {
  factoryChartsLeftOutOfCopy,
  factoryWidgetCopies,
  hostFactoryDashboardCopyLayoutRequestSchema,
  hostFactoryDashboardCopyLayoutResponseSchema,
  hostFactoryDashboardLayoutDefaultResponseSchema,
  FACTORY_REFERENCE_LABEL_KEYS,
} from "@traycer/protocol/host/factory-dashboard/layout-copy";
import type { FactoryWorkLabel } from "@traycer/protocol/host/factory-dashboard/schemas";
import type { FactoryWidgetV2 } from "@traycer/protocol/host/factory-dashboard/widgets-v2";
import { customTab, defaultWidget } from "./factory-dashboard-fixtures";

const RECENT_WORK = defaultWidget("overview", "recentWork", "items");
const OPEN_DEFECTS = defaultWidget("work", "openDefects", "items");
const MODEL_COST = defaultWidget("usage", "modelCost", "usage");
const BY_AGENT = defaultWidget("overview", "byAgent", "agents");

/** A `work`, an `items` and a `custom` chart, each filtered to `labels`. */
function filteredCharts(
  labels: FactoryWorkLabel[],
): readonly FactoryWidgetV2[] {
  return [
    {
      widgetId: "filteredWork",
      title: null,
      layout: { order: 1, span: 2, hidden: false },
      source: "work",
      visualization: "stat",
      query: {
        metric: "work.firstDeliveries",
        per: null,
        bucket: "total",
        groupBy: null,
        filters: { traffic: "all", origins: null, kinds: null, labels },
      },
    },
    { ...OPEN_DEFECTS, query: { ...OPEN_DEFECTS.query, labels } },
    {
      widgetId: "filteredCustom",
      title: null,
      layout: { order: 2, span: 2, hidden: false },
      source: "custom",
      visualization: "stat",
      query: { name: "triaged", version: 1, bucket: "total", labels },
    },
  ];
}

describe("factoryWidgetCopies", () => {
  it.each(FACTORY_REFERENCE_LABEL_KEYS)(
    "leaves out work, items and custom charts filtered to %s",
    (key) => {
      for (const spelled of [key, `  ${key.toUpperCase()} `]) {
        const charts = filteredCharts([
          { key: "area", value: "billing" },
          { key: spelled, value: "x" },
        ]);
        expect(charts.map(factoryWidgetCopies)).toEqual([false, false, false]);
      }
    },
  );

  it("takes a chart filtered to an ordinary label", () => {
    const charts = filteredCharts([{ key: "area", value: "billing" }]);
    expect(charts.map(factoryWidgetCopies)).toEqual([true, true, true]);
  });

  it("takes charts of sources that have no labels", () => {
    expect(
      [MODEL_COST, BY_AGENT, RECENT_WORK].map(factoryWidgetCopies),
    ).toEqual([true, true, true]);
  });
});

describe("factoryChartsLeftOutOfCopy", () => {
  it("counts the visible charts left out, over every tab", () => {
    const [work, items, custom] = filteredCharts([
      { key: "github.pr", value: "a/b#1" },
    ]);
    const hidden: FactoryWidgetV2 = {
      ...custom,
      widgetId: "hiddenCustom",
      layout: { ...custom.layout, hidden: true },
    };
    expect(
      factoryChartsLeftOutOfCopy([
        customTab("tab-a", [work, MODEL_COST, hidden]),
        customTab("tab-b", [items]),
      ]),
    ).toBe(2);
  });
});

describe("host.factory.dashboard.copyLayout", () => {
  it("copies to another task only", () => {
    const request = {
      epicId: "epic-1",
      toEpicId: "epic-2",
      operationId: "op-1",
    };
    expect(
      hostFactoryDashboardCopyLayoutRequestSchema.safeParse(request).success,
    ).toBe(true);
    expect(
      hostFactoryDashboardCopyLayoutRequestSchema.safeParse({
        ...request,
        toEpicId: "epic-1",
      }).success,
    ).toBe(false);
  });

  it.each([
    ["applied", null, true],
    ["stale", null, true],
    ["refused", "too_many_metrics", true],
    ["refused", null, false],
    ["applied", "too_many_metrics", false],
    ["stale", "too_many_metrics", false],
  ])("answers %s with refusal %s: valid %s", (outcome, refusal, valid) => {
    expect(
      hostFactoryDashboardCopyLayoutResponseSchema.safeParse({
        outcome,
        refusal,
      }).success,
    ).toBe(valid);
  });
});

describe("host.factory.dashboard.layoutDefault", () => {
  it.each([
    [{ layoutDefault: null }],
    [{ layoutDefault: { savedAt: 1_000, tabTitles: ["Overview", "Release"] } }],
  ])("reads back %j", (response) => {
    expect(
      hostFactoryDashboardLayoutDefaultResponseSchema.parse(
        JSON.parse(JSON.stringify(response)),
      ),
    ).toEqual(response);
  });
});
