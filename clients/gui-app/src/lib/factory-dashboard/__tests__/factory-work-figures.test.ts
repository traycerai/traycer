import { describe, expect, it } from "vitest";
import type { FactoryMetric } from "@traycer/protocol/host/factory-dashboard";
import type { FactoryWorkWidget } from "@/lib/factory-dashboard/factory-dashboard-model";
import {
  workBarRows,
  workTableColumns,
  workTableRows,
  workWidgetNotes,
} from "@/lib/factory-dashboard/factory-work-figures";
import { dividedBy, okResult, workWidget } from "./factory-work-fixtures";

const DEFECT_RATE_BARS = workWidget({
  widgetId: "defectRate",
  metric: "work.defectRate",
  groupBy: "kind",
  visualization: "bars",
  traffic: "all",
  labels: null,
  hidden: false,
});

describe("workBarRows for a rate", () => {
  it("states each group as count/denominator · percent, and a group without deliveries as a dash", () => {
    const rows = workBarRows(
      DEFECT_RATE_BARS,
      okResult({
        rows: [
          { group: "pull_request", count: 1, denominator: 4 },
          { group: "answer", count: 2, denominator: null },
        ],
        total: { count: 3, denominator: 4 },
      }),
      "all",
      "bars",
    );
    expect(rows.map((row) => [row.key, row.value, row.magnitude])).toEqual([
      ["answer", "—", 0],
      ["pull_request", "1/4 · 25%", 0.25],
    ]);
  });

  it("draws an ungrouped rate as one row with the same fraction", () => {
    const rows = workBarRows(
      {
        ...DEFECT_RATE_BARS,
        query: { ...DEFECT_RATE_BARS.query, groupBy: null },
      },
      okResult({ rows: [], total: { count: 2, denominator: 8 } }),
      "all",
      "bars",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: "total", value: "2/8 · 25%" });
  });
});

function ungrouped(
  metric: FactoryMetric,
  visualization: FactoryWorkWidget["visualization"],
): FactoryWorkWidget {
  return workWidget({
    widgetId: "w",
    metric,
    groupBy: null,
    visualization,
    traffic: "all",
    labels: null,
    hidden: false,
  });
}

function costPerDelivery(
  visualization: FactoryWorkWidget["visualization"],
): FactoryWorkWidget {
  return dividedBy(
    ungrouped("usage.cost", visualization),
    "work.firstDeliveries",
  );
}

describe("figures for usage and ratios", () => {
  it.each([
    {
      name: "a ratio",
      widget: costPerDelivery("bars"),
      counts: { count: 328_760_000, denominator: 11 },
      cell: { column: "Ratio", value: "$328.76 ÷ 11 · $29.89" },
    },
    {
      name: "cost",
      widget: ungrouped("usage.cost", "bars"),
      counts: { count: 2_500_000, denominator: null },
      cell: { column: "Cost", value: "$2.50" },
    },
    {
      name: "tokens",
      widget: ungrouped("usage.tokens", "bars"),
      counts: { count: 1_234_000, denominator: null },
      cell: { column: "Tokens", value: "1.2M" },
    },
  ])(
    "shows $name the same in a bar and a table row",
    ({ widget, counts, cell }) => {
      const result = okResult({
        rows: [{ group: null, ...counts }],
        total: counts,
      });

      expect(
        workBarRows(widget, result, "all", "bars").map((row) => row.value),
      ).toEqual([cell.value]);
      expect(workTableColumns(widget)).toEqual([cell.column]);
      expect(
        workTableRows(widget, result, "all").map((row) => row.cells),
      ).toEqual([[cell]]);
    },
  );

  function notesOf(
    widget: FactoryWorkWidget,
    denominator: number | null,
    turnsWithoutCost: number | null,
  ): readonly string[] {
    const counts = { count: 2_500_000, denominator };
    return workWidgetNotes({
      widget,
      result: {
        ...okResult({ rows: [{ group: null, ...counts }], total: counts }),
        turnsWithoutCost,
      },
      window: null,
      labelFilterActive: false,
    });
  }

  it.each([
    [0, []],
    [1, ["Leaves out 1 turn with no recorded cost."]],
    [3, ["Leaves out 3 turns with no recorded cost."]],
  ])(
    "says what a cost figure is and that it is missing %i turns",
    (missing, extra) => {
      expect(notesOf(ungrouped("usage.cost", "bars"), null, missing)).toEqual([
        "If billed at full API rate.",
        ...extra,
      ]);
    },
  );

  it("adds no note to tokens", () => {
    expect(notesOf(ungrouped("usage.tokens", "bars"), null, null)).toEqual([]);
  });

  it.each(["bars", "timeseries", "table"] as const)(
    "says only that there is nothing to divide by under %s",
    (visualization) => {
      expect(notesOf(costPerDelivery(visualization), 0, 2)).toEqual([
        "No deliveries in this period.",
      ]);
    },
  );

  it("leaves a stat with nothing to divide by to its own detail", () => {
    expect(notesOf(costPerDelivery("stat"), 0, 2)).toEqual([]);
  });

  it.each([
    {
      visualization: "stat" as const,
      notes: ["Leaves out 2 turns with no recorded cost."],
    },
    {
      visualization: "bars" as const,
      notes: [
        "No model cost in this period.",
        "Leaves out 2 turns with no recorded cost.",
      ],
    },
  ])(
    "says turns have no recorded cost when the cost divided by is none, under $visualization",
    ({ visualization, notes }) => {
      const widget = dividedBy(
        ungrouped("work.firstDeliveries", visualization),
        "usage.cost",
      );

      expect(notesOf(widget, 0, 2)).toEqual(notes);
    },
  );

  it("leaves what a cost is to a stat's own figure", () => {
    const missing = "Leaves out 2 turns with no recorded cost.";
    expect(notesOf(costPerDelivery("stat"), 4, 2)).toEqual([missing]);
    expect(notesOf(costPerDelivery("bars"), 4, 2)).toEqual([
      "If billed at full API rate.",
      missing,
    ]);
  });
});
