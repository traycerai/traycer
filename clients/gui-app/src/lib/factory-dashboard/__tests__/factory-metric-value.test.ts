import { describe, expect, it } from "vitest";
import type { FactoryMetric } from "@traycer/protocol/host/factory-dashboard";
import {
  formatMetricCount,
  formatMetricFigure,
  metricValue,
} from "@/lib/factory-dashboard/factory-metric-value";

/** A figure's number and its text, as a stat shows them. */
function figure(
  metric: FactoryMetric,
  per: FactoryMetric | null,
  count: number,
  denominator: number | null,
) {
  const value = metricValue({ metric, per }, { count, denominator });
  return {
    value,
    text: value === null ? null : formatMetricFigure({ metric, per }, value),
  };
}

describe("metricValue and formatMetricFigure", () => {
  it("reads cost in dollars, tokens compact and a count whole", () => {
    expect(figure("usage.cost", null, 328_760_000, null)).toEqual({
      value: 328.76,
      text: "$328.76",
    });
    expect(figure("usage.tokens", null, 1_234_000, null).text).toBe("1.2M");
    expect(figure("usage.turns", null, 1234, null).text).toBe("1,234");
    expect(formatMetricCount("usage.cost", 4_400_000)).toBe("$4.40");
  });

  it("reads the defect rate as a percentage of its deliveries", () => {
    expect(figure("work.defectRate", null, 1, 4)).toEqual({
      value: 0.25,
      text: "25%",
    });
  });

  it("reads a pair in its first metric's unit", () => {
    expect(
      figure("usage.cost", "work.firstDeliveries", 328_760_000, 11).text,
    ).toBe("$29.89");
    expect(
      figure("usage.tokens", "work.firstDeliveries", 25_000_000, 2).text,
    ).toBe("12.5M");
    expect(figure("usage.turns", "work.firstDeliveries", 7, 3).text).toBe(
      "2.33",
    );
  });

  it("keeps two significant figures of a figure below one", () => {
    expect(figure("work.iterations", "usage.turns", 1, 300).text).toBe(
      "0.0033",
    );
    expect(figure("usage.tokens", "usage.turns", 1, 300).text).toBe("0.0033");
  });

  it("keeps two significant figures of a cost ratio below a cent", () => {
    expect(
      figure("usage.cost", "usage.tokens", 4_300_000, 1_000_000).text,
    ).toBe("$0.0000043");
    expect(figure("usage.cost", "usage.turns", 7_000, 1).text).toBe("$0.007");
    expect(figure("usage.cost", "usage.turns", 9_960, 1).text).toBe("$0.01");
    expect(figure("usage.cost", "usage.turns", 0, 3).text).toBe("$0.00");
    expect(figure("usage.cost", null, 4_300, null).text).toBe("<$0.01");
  });

  it("reads a cost that divides in dollars", () => {
    expect(figure("work.firstDeliveries", "usage.cost", 11, 4_400_000)).toEqual(
      { value: 2.5, text: "2.5" },
    );
  });

  it.each([null, 0])(
    "gives no number for a denominator of %s",
    (denominator) => {
      expect(
        figure("usage.cost", "work.firstDeliveries", 5_000_000, denominator)
          .value,
      ).toBeNull();
      expect(
        figure("usage.cost", "work.firstDeliveries", 0, denominator),
      ).toEqual({ value: null, text: null });
      expect(figure("work.defectRate", null, 0, denominator).value).toBeNull();
    },
  );
});
