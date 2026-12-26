import { describe, expect, it } from "vitest";
import {
  calendarDay,
  dashboardPeriodRange,
  type DashboardPeriod,
} from "@/lib/factory-dashboard/dashboard-period";

const TODAY = "2026-12-21";

/** A task that began `age` calendar days ago, today included, in UTC. */
function range(period: DashboardPeriod, age: number | null) {
  return dashboardPeriodRange({
    period,
    taskCreatedAt: age === null ? null : Date.UTC(2026, 11, 21 - (age - 1), 12),
    timeZone: "UTC",
    today: TODAY,
    compare: true,
  });
}

describe("dashboardPeriodRange", () => {
  it.each([
    { period: 1, fromDay: "2026-12-21", weekly: false, prior: "yesterday" },
    {
      period: 7,
      fromDay: "2026-12-15",
      weekly: false,
      prior: "the week before",
    },
    {
      period: 30,
      fromDay: "2026-11-22",
      weekly: false,
      prior: "the 30 days before",
    },
    {
      period: 90,
      fromDay: "2026-09-23",
      weekly: true,
      prior: "the 90 days before",
    },
  ] as const)(
    "covers the last $period days of an older task",
    ({ period, fromDay, weekly, prior }) => {
      expect(range(period, 400)).toMatchObject({
        windowDays: period,
        wholeTask: false,
        fromDay,
        toDay: TODAY,
        weekly,
        priorLabel: prior,
        coversTask: false,
      });
    },
  );

  it.each([
    { age: 100, windowDays: 100, workCapped: false, weekly: true },
    { age: 89, windowDays: 89, workCapped: false, weekly: false },
    { age: 366, windowDays: 366, workCapped: false, weekly: true },
    { age: 500, windowDays: 366, workCapped: true, weekly: true },
    { age: null, windowDays: 366, workCapped: false, weekly: true },
  ])(
    "asks for $windowDays days of work for the whole of a task $age days old",
    ({ age, windowDays, workCapped, weekly }) => {
      expect(range("task", age)).toMatchObject({
        wholeTask: true,
        windowDays,
        workCapped,
        weekly,
        priorLabel: null,
      });
    },
  );

  it("compares only a task with a whole period before this one", () => {
    expect(range(7, 14).priorLabel).toBe("the week before");
    expect(range(7, 13).priorLabel).toBeNull();
    expect(range(7, null).priorLabel).toBeNull();
  });

  it("says a period holding the task's whole life, and its first day", () => {
    expect(range(7, 7)).toMatchObject({ coversTask: true, firstDay: false });
    expect(range(7, 8).coversTask).toBe(false);
    expect(range(7, 1).firstDay).toBe(true);
  });

  it("counts the task's age in the viewer's days across a daylight saving change", () => {
    // 23:30 on Mar 7 in New York, the evening before the clocks go forward.
    const createdAt = Date.UTC(2026, 2, 8, 4, 30);
    // 23:30 on Mar 8 there, after the change.
    const now = Date.UTC(2026, 2, 9, 3, 30);
    const timeZone = "America/New_York";
    const today = calendarDay(now, timeZone);

    expect(today).toBe("2026-03-08");
    expect(
      dashboardPeriodRange({
        period: "task",
        taskCreatedAt: createdAt,
        timeZone,
        today,
        compare: false,
      }),
    ).toMatchObject({ windowDays: 2, fromDay: "2026-03-07" });
  });
});
