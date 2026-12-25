import { describe, expect, it } from "vitest";
import { countBefore } from "@/lib/factory-dashboard/dashboard-summary";
import { okResult } from "@/lib/factory-dashboard/__tests__/factory-work-fixtures";

describe("countBefore", () => {
  it("counts only the days before the period's first", () => {
    const row = (day: string | null, count: number) => ({
      day,
      group: null,
      count,
      denominator: null,
    });

    expect(
      countBefore(
        {
          ...okResult({
            total: { count: 15, denominator: null },
            rows: [],
          }),
          rows: [
            row("2026-12-13", 4),
            row("2026-12-14", 5),
            row("2026-12-15", 6),
          ],
        },
        "2026-12-15",
      ),
    ).toBe(9);
  });
});
