import { describe, expect, it } from "vitest";
import { usageAnswer } from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import { chartDays } from "@/lib/factory-dashboard/dashboard-bar-chart";
import {
  buildUsageBars,
  usageStat,
  usageWindowDays,
} from "@/lib/factory-dashboard/dashboard-usage";

/** The last two days: Claude $28.26 and $9, Codex $31.50 and $29. */
const ANSWER = usageAnswer({
  window: undefined,
  windowDays: 2,
  epicId: "epic-dashboard",
  timezone: "UTC",
  owner: null,
});

describe("buildUsageBars", () => {
  it("splits each day by harness, the largest first, with each one's total", () => {
    const bars = buildUsageBars({
      buckets: ANSWER.summary.buckets,
      days: chartDays(usageWindowDays(ANSWER.summary.window), false),
      metric: "usage.cost",
      groupBy: "harness",
    });

    expect(bars.scale.order).toEqual(["codex", "claude"]);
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
});

describe("usageStat", () => {
  const priced = (pricedFactCount: number, unpricedFactCount: number) => ({
    ...ANSWER,
    coverage: { ...ANSWER.coverage, pricedFactCount, unpricedFactCount },
  });

  it("says how many turns a partial cost leaves out", () => {
    expect(usageStat(priced(66, 2), "usage.cost")).toEqual({
      value: "$97.76*",
      details: ["* if billed at full API rate", "2 turns not counted"],
    });
  });

  it("shows no figure, never $0, when no turn has a price", () => {
    expect(usageStat(priced(0, 68), "usage.cost").value).toBe("—");
  });
});
