import { describe, expect, it } from "vitest";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import {
  buildSandboxDailyCostBars,
  buildSandboxDailyCostOption,
  formatSandboxCompactDateRange,
  formatSandboxPrintedBarAmount,
  sandboxBarAxisLabels,
  type SandboxDailyCostBar,
} from "@/lib/usage-analytics/sandbox-daily-cost-chart";

function barsEndingOn27December(count: number): readonly SandboxDailyCostBar[] {
  return buildSandboxDailyCostBars(
    lastNCalendarDays(count, "UTC", Date.UTC(2026, 11, 27, 12)),
    [],
    "2026-12-27",
  );
}

/** Seven days across a month and year boundary, the last of them today. */
const WEEK = buildSandboxDailyCostBars(
  lastNCalendarDays(7, "UTC", Date.UTC(2027, 0, 3, 12)),
  [],
  "2027-01-03",
);

describe("buildSandboxDailyCostBars", () => {
  const days = ["2026-12-25", "2026-12-26", "2026-12-27"];

  it("fills absent days with zero, adds duplicate dates and keeps a negative day", () => {
    expect(
      buildSandboxDailyCostBars(
        days,
        [
          { date: "2026-12-27", settledAmountMc: 5 },
          { date: "2026-12-27", settledAmountMc: 7 },
          { date: "2026-12-25", settledAmountMc: -3 },
          { date: "2026-12-01", settledAmountMc: 100 },
        ],
        "2026-12-27",
      ),
    ).toEqual([
      { date: "2026-12-25", amountMc: -3, isToday: false },
      { date: "2026-12-26", amountMc: 0, isToday: false },
      { date: "2026-12-27", amountMc: 12, isToday: true },
    ]);
  });

  it.each([
    {
      name: "the named day",
      todayDate: "2026-12-26",
      marked: [false, true, false],
    },
    {
      name: "the last day when none is named",
      todayDate: null,
      marked: [false, false, true],
    },
  ])("marks $name as today", ({ todayDate, marked }) => {
    expect(
      buildSandboxDailyCostBars(days, [], todayDate).map((bar) => bar.isToday),
    ).toEqual(marked);
  });
});

describe("formatSandboxCompactDateRange", () => {
  it.each([
    { days: ["2026-12-21", "2026-12-27"], range: "Dec 21 – Dec 27" },
    {
      days: ["2026-12-29", "2027-01-04"],
      range: "Dec 29, 2026 – Jan 4, 2027",
    },
  ])("reads $range", ({ days, range }) => {
    expect(formatSandboxCompactDateRange(days)).toBe(range);
  });
});

describe("formatSandboxPrintedBarAmount", () => {
  it.each([
    { amountMc: 0, printed: "" },
    { amountMc: 74_000, printed: "$74" },
    { amountMc: 12_400, printed: "$12.40" },
    { amountMc: 5, printed: "$0.005" },
    { amountMc: -1_500, printed: "-$1.50" },
  ])("prints $amountMc as '$printed'", ({ amountMc, printed }) => {
    expect(formatSandboxPrintedBarAmount(amountMc)).toBe(printed);
  });
});

describe("sandboxBarAxisLabels", () => {
  const full = [
    "Dec 28",
    "Dec 29",
    "Dec 30",
    "Dec 31",
    "Jan 1",
    "Jan 2",
    "Today",
  ];

  it.each([
    { slotWidth: null, labels: full },
    { slotWidth: 44, labels: full },
    {
      slotWidth: 43,
      labels: ["Dec 28", "29", "30", "31", "Jan 1", "2", "Today"],
    },
  ])(
    "labels seven days at a slot width of $slotWidth",
    ({ slotWidth, labels }) => {
      expect(sandboxBarAxisLabels(WEEK, slotWidth)).toEqual(labels);
    },
  );

  it.each([30, 90])(
    "thins %i days without letting two labels collide, and ends on Today",
    (count) => {
      const slotWidth = 10;
      const labels = sandboxBarAxisLabels(
        barsEndingOn27December(count),
        slotWidth,
      );
      // A month-and-day is 48 wide, "Today" 40 and a day alone 24.
      const widthOf = (label: string): number => {
        if (label === "Today") return 40;
        return label.includes(" ") ? 48 : 24;
      };
      const shown = labels.flatMap((label, index) =>
        label === "" ? [] : [{ label, index }],
      );
      const gaps = shown.slice(1).map((next, position) => {
        const previous = shown[position];
        return (
          (next.index - previous.index) * slotWidth -
          (widthOf(previous.label) + widthOf(next.label)) / 2
        );
      });

      expect(labels).toHaveLength(count);
      expect(labels.at(-1)).toBe("Today");
      expect(shown.length).toBeGreaterThan(2);
      expect(shown.length).toBeLessThan(count);
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(0);
    },
  );

  it("thins an unmeasured month to every fifth day", () => {
    expect(
      sandboxBarAxisLabels(barsEndingOn27December(30), null).filter(
        (label) => label !== "",
      ),
    ).toEqual([
      "Nov 28",
      "Dec 3",
      "Dec 8",
      "Dec 13",
      "Dec 18",
      "Dec 23",
      "Today",
    ]);
  });
});

describe("buildSandboxDailyCostOption", () => {
  const bars = buildSandboxDailyCostBars(
    ["2026-12-26", "2026-12-27"],
    [
      { date: "2026-12-26", settledAmountMc: 2_000 },
      { date: "2026-12-27", settledAmountMc: -1_500 },
    ],
    "2026-12-27",
  );

  it.each([
    {
      name: "printed amounts with a negative bar",
      showBarAmounts: true,
      lastAmountMc: -1_500,
      margin: 22,
    },
    {
      name: "printed amounts with no negative bar",
      showBarAmounts: true,
      lastAmountMc: 1_500,
      margin: 8,
    },
    {
      name: "a negative bar with no printed amounts",
      showBarAmounts: false,
      lastAmountMc: -1_500,
      margin: 8,
    },
  ])(
    "sets the date labels $margin below the plot for $name",
    ({ showBarAmounts, lastAmountMc, margin }) => {
      const option = buildSandboxDailyCostOption({
        bars: buildSandboxDailyCostBars(
          ["2026-12-27"],
          [{ date: "2026-12-27", settledAmountMc: lastAmountMc }],
          "2026-12-27",
        ),
        labels: ["Today"],
        showBarAmounts,
        fontFamily: "sans-serif",
      });

      expect(option.xAxis).toMatchObject({ axisLabel: { margin } });
    },
  );

  it("prints no amounts on the bars when they are turned off", () => {
    const option = buildSandboxDailyCostOption({
      bars,
      labels: ["Dec 26", "Today"],
      showBarAmounts: false,
      fontFamily: "sans-serif",
    });

    expect(option.series).toMatchObject([
      {
        label: { show: false },
        data: [{ label: undefined }, { label: undefined }],
      },
    ]);
  });

  it("keeps the series colour on hover and puts a negative bar's amount below it", () => {
    const option = buildSandboxDailyCostOption({
      bars,
      labels: ["Dec 26", "Today"],
      showBarAmounts: true,
      fontFamily: "sans-serif",
    });

    expect(option.series).toMatchObject([
      {
        label: { show: true, position: "top" },
        emphasis: { itemStyle: { color: "var(--usage-series-1)" } },
        data: [
          { value: 2_000, label: undefined },
          { value: -1_500, label: { position: "bottom" } },
        ],
      },
    ]);
  });
});
