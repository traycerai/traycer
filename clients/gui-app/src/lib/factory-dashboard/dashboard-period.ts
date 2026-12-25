import { FACTORY_METRICS_WINDOW_DAYS_MAX } from "@traycer/protocol/host/factory-dashboard";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";

/** What a person picks in the period menu; `task` is the whole task. */
export type DashboardPeriod = 1 | 7 | 30 | 90 | "task";

export const DEFAULT_DASHBOARD_PERIOD: DashboardPeriod = 7;

export const DASHBOARD_PERIODS: readonly DashboardPeriod[] = [
  1,
  7,
  30,
  90,
  "task",
];

/** From here a bar is a week. */
const WEEKLY_FROM_DAYS = 90;

const DAY_MS = 86_400_000;

const PERIOD_LABELS: Readonly<Record<DashboardPeriod, string>> = {
  1: "Today",
  7: "Last 7 days",
  30: "Last 30 days",
  90: "Last 90 days",
  task: "Whole task",
};

/** The same where the row is narrow. */
const SHORT_PERIOD_LABELS: Readonly<Record<DashboardPeriod, string>> = {
  1: "Today",
  7: "7 days",
  30: "30 days",
  90: "90 days",
  task: "Whole task",
};

const PRIOR_PERIOD_LABELS: Readonly<
  Record<Exclude<DashboardPeriod, "task">, string>
> = {
  1: "yesterday",
  7: "the week before",
  30: "the 30 days before",
  90: "the 90 days before",
};

export function dashboardPeriodLabel(period: DashboardPeriod): string {
  return PERIOD_LABELS[period];
}

export function shortDashboardPeriodLabel(period: DashboardPeriod): string {
  return SHORT_PERIOD_LABELS[period];
}

/** The period a dashboard draws, as its queries and charts read it. */
export interface DashboardPeriodRange {
  readonly period: DashboardPeriod;
  /**
   * The days work figures cover. For the whole task this is the task's age,
   * up to the longest window the host answers.
   */
  readonly windowDays: number;
  /** Usage reads the whole task itself instead of `windowDays`. */
  readonly wholeTask: boolean;
  /** The whole task is older than work figures reach. */
  readonly workCapped: boolean;
  readonly weekly: boolean;
  /** The period before, by name; `null` when it is not compared. */
  readonly priorLabel: string | null;
  /** The period holds the task's whole life, so nothing came before it. */
  readonly coversTask: boolean;
  /** The task began today, so there are no days to compare yet. */
  readonly firstDay: boolean;
  /** Its first and last calendar day, as `YYYY-MM-DD`. */
  readonly fromDay: string;
  readonly toDay: string;
}

/** The calendar day of a moment, as `YYYY-MM-DD`. */
export function calendarDay(at: number, timeZone: string): string {
  return lastNCalendarDays(1, timeZone, at)[0];
}

function dayStart(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

/** Calendar days from one day to a later one, both included. */
export function calendarAgeDays(sinceDay: string, today: string): number {
  return Math.max(
    1,
    Math.round((dayStart(today) - dayStart(sinceDay)) / DAY_MS) + 1,
  );
}

/** The first of the `days` calendar days that end with `lastDay`. */
function firstOfDays(days: number, lastDay: string): string {
  return new Date(dayStart(lastDay) - (days - 1) * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/**
 * `taskCreatedAt` is `null` while the task's own record is not read yet: the
 * whole task then asks for the longest window, and nothing is compared.
 * A task younger than two periods has no full period before this one.
 */
export function dashboardPeriodRange(input: {
  readonly period: DashboardPeriod;
  readonly taskCreatedAt: number | null;
  readonly timeZone: string;
  /** The viewer's calendar day. */
  readonly today: string;
  readonly compare: boolean;
}): DashboardPeriodRange {
  const { period, taskCreatedAt, today } = input;
  const age =
    taskCreatedAt === null
      ? null
      : calendarAgeDays(calendarDay(taskCreatedAt, input.timeZone), today);
  if (period === "task") {
    const windowDays = Math.min(
      age ?? FACTORY_METRICS_WINDOW_DAYS_MAX,
      FACTORY_METRICS_WINDOW_DAYS_MAX,
    );
    return {
      period,
      windowDays,
      wholeTask: true,
      workCapped: age !== null && age > FACTORY_METRICS_WINDOW_DAYS_MAX,
      weekly: windowDays >= WEEKLY_FROM_DAYS,
      priorLabel: null,
      coversTask: true,
      firstDay: age === 1,
      fromDay: firstOfDays(windowDays, today),
      toDay: today,
    };
  }
  const compared = input.compare && age !== null && age >= period * 2;
  return {
    period,
    windowDays: period,
    wholeTask: false,
    workCapped: false,
    weekly: period >= WEEKLY_FROM_DAYS,
    priorLabel: compared ? PRIOR_PERIOD_LABELS[period] : null,
    coversTask: age !== null && age <= period,
    firstDay: age === 1,
    fromDay: firstOfDays(period, today),
    toDay: today,
  };
}
