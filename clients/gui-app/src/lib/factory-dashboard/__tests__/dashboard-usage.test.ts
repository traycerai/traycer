import { describe, expect, it } from "vitest";
import { usageAnswer } from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import { response } from "@/components/usage-analytics/__tests__/usage-summary-fixtures";
import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";
import {
  buildDashboardBarOption,
  chartDays,
} from "@/lib/factory-dashboard/dashboard-bar-chart";
import {
  buildUsageBars,
  formatUsageMetric,
  usageChartNotes,
  usageStat,
  usageWindowDays,
} from "@/lib/factory-dashboard/dashboard-usage";

type Bucket = UsageSummaryResponse["summary"]["buckets"][number];
type Metric = Parameters<typeof usageStat>[1];

const TOKENS = {
  uncachedInputTokens: 60,
  cacheReadInputTokens: 20,
  cacheCreationTokens: 5,
  outputTokens: 15,
};

function bucket(day: string, harnessId: string, knownCostUsd: number): Bucket {
  return {
    day,
    harnessId,
    model: `${harnessId}-model`,
    factCount: 2,
    tokens: TOKENS,
    knownCostUsd,
    knownCacheSavingsUsd: 0.25,
    knownReasoningTokens: 0,
    costProvenance: "providerReported",
  };
}

/** One harness, three turns, one of them with no usage reported. */
function answer(
  servedBy: UsageSummaryResponse["servedBy"],
  factCount: number,
): UsageSummaryResponse {
  const base = response({ servedBy, hostBuckets: [] });
  const { summary } = base;
  return {
    ...base,
    summary: {
      ...summary,
      totals: {
        ...summary.totals,
        factCount,
        tokens: TOKENS,
        knownCostUsd: 2,
        knownCacheSavingsUsd: 0.25,
        knownReasoningTokens: 7,
      },
      buckets: [bucket("2026-08-09", "claude", 2)],
      usageCompletenessBreakdown: { measured: 2, partial: 0, absent: 1 },
    },
  };
}

const LOCAL =
  "This computer's usage only — not synced across your other devices.";
const ABSENT = "Leaves out 1 turn with no usage reported.";

describe("the usage bars", () => {
  const days = Array.from(
    { length: 14 },
    (_, at) => `2026-08-${String(at + 1).padStart(2, "0")}`,
  );
  const buckets = [
    bucket("2026-08-02", "claude", 1),
    bucket("2026-08-07", "claude", 2),
    bucket("2026-08-08", "codex", 4),
    // Before the period.
    bucket("2026-07-31", "codex", 100),
  ];

  it.each([
    { metric: "usage.cost" as const, weeks: [3, 4] },
    { metric: "usage.tokens" as const, weeks: [200, 100] },
    { metric: "usage.turns" as const, weeks: [4, 2] },
    { metric: "usage.output" as const, weeks: [30, 15] },
    { metric: "usage.cacheSavings" as const, weeks: [0.5, 0.25] },
  ])("add up $metric by the week, within the period", (entry) => {
    const bars = buildUsageBars({
      buckets,
      days: chartDays(days, true),
      metric: entry.metric,
      groupBy: null,
    });

    expect(bars.columns.map((column) => [column.day, column.total])).toEqual([
      ["2026-08-01", entry.weeks[0]],
      ["2026-08-08", entry.weeks[1]],
    ]);
  });
});

it("labels a money axis in plain amounts", () => {
  const bars = buildUsageBars({
    buckets: [bucket("2026-08-02", "claude", 1)],
    days: chartDays(["2026-08-02"], false),
    metric: "usage.cost",
    groupBy: null,
  });
  const { yAxis } = buildDashboardBarOption({
    ...bars,
    labels: ["Aug 2"],
    formatValue: (value) => formatUsageMetric(value, "usage.cost"),
    fontFamily: "sans-serif",
  });
  const axis = [yAxis].flat().at(0);
  if (axis?.type !== "value") throw new Error("no value axis");
  const format = axis.axisLabel?.formatter;
  if (typeof format !== "function") throw new Error("no axis labels");

  expect([90, 0.5].map((value) => format(value, 0, undefined))).toEqual([
    "$90",
    "$0.50",
  ]);
});

describe("a usage figure's own lines", () => {
  it.each([
    {
      metric: "usage.tokens" as const,
      value: "100",
      details: ["25% of input cached", ABSENT],
    },
    {
      metric: "usage.output" as const,
      value: "15",
      details: ["7 reasoning"],
    },
    {
      metric: "usage.cacheSavings" as const,
      value: "$0.25",
      details: ["Estimated"],
    },
    { metric: "usage.turns" as const, value: "3", details: [] },
  ])("reads $value for $metric", ({ metric, value, details }) => {
    const stat = usageStat(answer("cloud", 3), metric);

    expect([stat.value, stat.details]).toEqual([value, details]);
  });

  it.each<{ metric: Metric; details: readonly string[] }>([
    { metric: "usage.tokens", details: ["25% of input cached", ABSENT, LOCAL] },
    { metric: "usage.turns", details: [LOCAL] },
    { metric: "usage.output", details: ["7 reasoning", LOCAL] },
    { metric: "usage.cacheSavings", details: ["Estimated", LOCAL] },
  ])("say when $metric is this computer's alone", ({ metric, details }) => {
    expect(usageStat(answer("local", 3), metric).details).toEqual(details);
  });

  it("names no harness's share where one harness did it all", () => {
    expect(usageStat(answer("cloud", 3), "usage.cost").more).not.toContain("%");
  });
});

describe("a chart's notes", () => {
  it.each<{ metric: Metric; notes: readonly string[] }>([
    { metric: "usage.cost", notes: ["* if billed at full API rate", LOCAL] },
    { metric: "usage.turns", notes: ["3 turns in this period", LOCAL] },
    { metric: "usage.tokens", notes: [ABSENT, LOCAL] },
    { metric: "usage.cacheSavings", notes: ["Estimated", LOCAL] },
  ])("say what $metric leaves out or adds up to", ({ metric, notes }) => {
    expect(usageChartNotes(answer("local", 3), metric)).toEqual(notes);
  });

  it("keep only the scope where there is no usage", () => {
    expect(usageChartNotes(answer("local", 0), "usage.cost")).toEqual([LOCAL]);
  });
});

describe("usage by harness and by price", () => {
  /** The last two days: Claude $28.26 and $9, Codex $31.50 and $29. */
  const twoDays = usageAnswer({
    window: undefined,
    windowDays: 2,
    epicId: "epic-dashboard",
    timezone: "UTC",
    owner: null,
  });

  it("splits each day by harness, the largest first, with each one's total", () => {
    const bars = buildUsageBars({
      buckets: twoDays.summary.buckets,
      days: chartDays(usageWindowDays(twoDays.summary.window), false),
      metric: "usage.cost",
      groupBy: "harness",
    });

    expect(bars.scale.order.map(bars.scale.labelFor)).toEqual([
      "Codex",
      "Claude Code",
    ]);
    expect(bars.columns.map((column) => column.day)).toEqual([
      "2026-12-20",
      "2026-12-21",
    ]);
    expect(bars.columns[1].total).toBeCloseTo(59.76);
    expect(bars.totals.get("codex")).toBeCloseTo(60.5);
    expect(bars.totals.get("claude")).toBeCloseTo(37.26);
  });

  it.each([
    { priced: 66, unpriced: 2, value: "$97.76*" },
    { priced: 0, unpriced: 68, value: "—" },
  ])(
    "reads $value with $unpriced turns that have no price",
    ({ priced, unpriced, value }) => {
      const stat = usageStat(
        {
          ...twoDays,
          coverage: {
            ...twoDays.coverage,
            pricedFactCount: priced,
            unpricedFactCount: unpriced,
          },
        },
        "usage.cost",
      );

      expect(stat.value).toBe(value);
    },
  );
});
