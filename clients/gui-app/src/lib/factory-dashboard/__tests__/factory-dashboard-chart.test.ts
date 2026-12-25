import { describe, expect, it } from "vitest";
import type {
  FactoryMetric,
  FactoryTraffic,
} from "@traycer/protocol/host/factory-dashboard";
import { chartDays } from "@/lib/factory-dashboard/dashboard-bar-chart";
import { buildFactoryChart } from "@/lib/factory-dashboard/factory-dashboard-chart";
import type {
  FactoryMetricsOkResult,
  FactoryWorkWidget,
} from "@/lib/factory-dashboard/factory-dashboard-model";

const DAYS = ["2026-12-01", "2026-12-02", "2026-12-03"];

function timeseries(
  metric: FactoryMetric,
  groupBy: "origin" | "kind" | null,
): FactoryWorkWidget {
  return {
    widgetId: "chart",
    title: null,
    source: "work",
    query: {
      metric,
      per: null,
      bucket: "day",
      groupBy,
      filters: {
        traffic: "all",
        origins: null,
        kinds: null,
        labels: null,
      },
    },
    visualization: "timeseries",
    layout: { order: 0, span: 4, hidden: false },
  };
}

function result(
  rows: readonly {
    readonly day: string;
    readonly group: string | null;
    readonly count: number;
    readonly denominator: number | null;
  }[],
): FactoryMetricsOkResult {
  return {
    queryId: "q0",
    status: "ok",
    rows: [...rows],
    total: {
      count: rows.reduce((sum, row) => sum + row.count, 0),
      denominator: null,
    },
    freshness: { ingestedThroughAt: null, lagging: false },
    captureFromAt: null,
    turnsWithoutCost: null,
  };
}

function build(
  widget: FactoryWorkWidget,
  metricsResult: FactoryMetricsOkResult,
  traffic: FactoryTraffic,
) {
  return buildFactoryChart({
    widget,
    result: metricsResult,
    days: chartDays(DAYS, false),
    traffic,
  });
}

describe("buildFactoryChart", () => {
  it("zero-fills every day of the window for a count", () => {
    const chart = build(
      timeseries("work.firstDeliveries", null),
      result([
        { day: "2026-12-01", group: null, count: 2, denominator: null },
        { day: "2026-12-03", group: null, count: 1, denominator: null },
      ]),
      "all",
    );
    expect(chart.columns.map((column) => column.day)).toEqual(DAYS);
    expect(chart.columns.map((column) => column.total)).toEqual([2, 0, 1]);
    expect(chart.columns[1]?.segments).toEqual([
      { seriesKey: "total", value: 0 },
    ]);
    expect(chart.scale.labelFor("total")).toBe("First deliveries");
    expect(chart.formatValue(1234)).toBe("1,234");
  });

  it("draws a defect rate as one series with gaps on days without deliveries, even when grouped by kind", () => {
    const chart = build(
      timeseries("work.defectRate", "kind"),
      result([
        { day: "2026-12-01", group: "pull_request", count: 1, denominator: 2 },
        { day: "2026-12-01", group: "answer", count: 1, denominator: 2 },
        { day: "2026-12-03", group: "answer", count: 0, denominator: 0 },
      ]),
      "all",
    );
    expect(chart.columns[0]?.segments).toEqual([
      { seriesKey: "total", value: 0.5 },
    ]);
    expect(chart.columns[1]?.segments).toEqual([]);
    expect(chart.columns[2]?.segments).toEqual([]);
    expect(chart.scale.labelFor("total")).toBe("Defect rate");
    expect(chart.formatValue(0.25)).toBe("25%");
  });

  it("divides each day's own numbers, in dollars, with a gap where there is nothing to divide by", () => {
    const widget = timeseries("usage.cost", null);
    const chart = build(
      {
        ...widget,
        query: { ...widget.query, per: "work.firstDeliveries" },
      },
      result([
        {
          day: "2026-12-01",
          group: null,
          count: 3_000_000,
          denominator: 2,
        },
        {
          day: "2026-12-02",
          group: null,
          count: 1_000_000,
          denominator: 0,
        },
        { day: "2026-12-03", group: null, count: 0, denominator: 4 },
      ]),
      "all",
    );
    expect(chart.columns.map((column) => column.segments)).toEqual([
      [{ seriesKey: "total", value: 1.5 }],
      [],
      [{ seriesKey: "total", value: 0 }],
    ]);
    expect(chart.scale.labelFor("total")).toBe("Model cost per delivery");
    expect(chart.formatValue(1.5)).toBe("$1.50");
  });

  it.each([
    { does: "adds up", metric: "work.iterations" as const, total: 3 },
    // One item revised on two days is one revised item.
    {
      does: "does not add up",
      metric: "work.iteratedItems" as const,
      total: undefined,
    },
  ])("$does the days of $metric", ({ metric, total }) => {
    const chart = build(
      timeseries(metric, "kind"),
      result([
        { day: "2026-12-01", group: "review", count: 1, denominator: null },
        { day: "2026-12-02", group: "review", count: 2, denominator: null },
      ]),
      "all",
    );
    expect(chart.totals?.get("review")).toBe(total);
  });

  it("draws cost alone in dollars", () => {
    const chart = build(
      timeseries("usage.cost", null),
      result([
        {
          day: "2026-12-02",
          group: null,
          count: 2_500_000,
          denominator: null,
        },
      ]),
      "all",
    );
    expect(chart.columns.map((column) => column.total)).toEqual([0, 2.5, 0]);
  });

  it("keeps only the origins in traffic on each day", () => {
    const rows = [
      { day: "2026-12-01", group: "human", count: 1, denominator: null },
      { day: "2026-12-01", group: "a2a_internal", count: 5, denominator: null },
      {
        day: "2026-12-02",
        group: "worker_parent",
        count: 2,
        denominator: null,
      },
    ];
    const widget = timeseries("messages.received", "origin");
    const external = build(widget, result(rows), "external");
    expect(external.columns.map((column) => column.total)).toEqual([1, 0, 0]);
    expect(external.columns[0]?.segments).toEqual([
      { seriesKey: "human", value: 1 },
    ]);
    const internal = build(widget, result(rows), "internal");
    expect(internal.columns.map((column) => column.total)).toEqual([5, 2, 0]);
    expect(internal.columns[1]?.segments.map((s) => s.seriesKey)).toEqual([
      "a2a_internal",
      "worker_parent",
    ]);
    expect(internal.scale.labelFor("worker_parent")).toBe("Worker ↔ parent");
  });
});
