import { describe, expect, it } from "vitest";
import { workBarRows } from "@/lib/factory-dashboard/factory-work-figures";
import { okResult, workWidget } from "./factory-work-fixtures";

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
