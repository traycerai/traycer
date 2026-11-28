const DAY_MS = 24 * 60 * 60 * 1000;

const clockFormat = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});
const longWeekdayFormat = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
});
const shortDateFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});
const yearDateFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

function startOfLocalDay(at: number): number {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/** Whole local calendar days from `at`'s day to `now`'s; 0 is today. */
function localDaysAgo(at: number, now: number): number {
  return Math.round((startOfLocalDay(now) - startOfLocalDay(at)) / DAY_MS);
}

/**
 * The time under a group of bubbles: always the clock. The day it belongs to
 * is the separator's above the group.
 */
export function courierClockLabel(at: number): string {
  return clockFormat.format(at);
}

/**
 * A day separator: "Today", "Yesterday", the weekday within the last six
 * days, else the date.
 */
export function courierDayLabel(at: number, now: number): string {
  const days = localDaysAgo(at, now);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days <= 6) return longWeekdayFormat.format(at);
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return (sameYear ? shortDateFormat : yearDateFormat).format(at);
}
