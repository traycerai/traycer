import { describe, expect, it } from "vitest";
import {
  barAxisLabels,
  buildDashboardBarOption,
  chartDays,
} from "@/lib/factory-dashboard/dashboard-bar-chart";

/** `count` days of December 2026, from the given one. */
function december(from: number, count: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `2026-12-${String(from + index).padStart(2, "0")}`,
  );
}

function option(values: readonly number[]) {
  return buildDashboardBarOption({
    columns: values.map((value, index) => ({
      day: december(1, values.length)[index],
      segments: [{ seriesKey: "total", value }],
      total: value,
    })),
    scale: {
      order: ["total"],
      colorVar: () => "red",
      labelFor: () => "Total",
    },
    labels: [],
    formatValue: String,
    fontFamily: "sans-serif",
  });
}

describe("chartDays", () => {
  it("counts weeks back from the last day, leaving the short one oldest", () => {
    const days = december(1, 10);

    const weeks = chartDays(days, true);

    expect(weeks.keys).toEqual(["2026-12-01", "2026-12-04"]);
    expect(days.map((day) => weeks.keyOf.get(day))).toEqual([
      ...Array<string>(3).fill("2026-12-01"),
      ...Array<string>(7).fill("2026-12-04"),
    ]);
  });
});

describe("barAxisLabels", () => {
  it("names the month once and then the day alone under narrow bars", () => {
    expect(
      barAxisLabels(
        ["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02"],
        40,
        false,
      ),
    ).toEqual(["Nov 29", "30", "Dec 1", "2"]);
  });

  it("names every few bars where each is narrower than a label", () => {
    expect(barAxisLabels(december(1, 5), 18, false)).toEqual([
      "Dec 1",
      "",
      "3",
      "",
      "5",
    ]);
  });

  it("leaves out the day after a month's name where the two would touch", () => {
    const days = Array.from({ length: 30 }, (_, index) =>
      new Date(Date.UTC(2026, 10, 25 + index)).toISOString().slice(0, 10),
    );

    expect(
      barAxisLabels(days, 11, false)
        .filter((label) => label !== "")
        .slice(0, 3),
    ).toEqual(["Nov 25", "Dec 1", "7"]);
  });

  it("names about five weeks in full however wide the bars", () => {
    const labels = barAxisLabels(december(1, 13), 100, true);

    expect(labels.filter((label) => label !== "")).toEqual([
      "Dec 1",
      "Dec 4",
      "Dec 7",
      "Dec 10",
      "Dec 13",
    ]);
  });
});

describe("buildDashboardBarOption", () => {
  it.each([
    { values: [3, 7], interval: 4 },
    { values: [1, 1], interval: 1 },
    { values: [0.3, 0.9], interval: 0.5 },
  ])(
    "draws three lines, the middle at $interval, over $values",
    ({ values, interval }) => {
      expect(option(values).yAxis).toMatchObject({
        min: 0,
        interval,
        max: interval * 2,
      });
    },
  );

  it("draws no mark for zero", () => {
    expect(option([0, 2]).series).toMatchObject([
      { data: [{ value: null }, { value: 2 }] },
    ]);
  });
});
