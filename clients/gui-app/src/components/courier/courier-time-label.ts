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
 * The clock, and the day too where it is another one than `from`'s, by its
 * name or date alone, so the label is the same whenever it is read.
 */
export function courierClockLabelSince(at: number, from: number): string {
  const days = localDaysAgo(from, at);
  if (days === 0) return courierClockLabel(at);
  const day = days <= 6 ? longWeekdayFormat : shortDateFormat;
  return `${courierClockLabel(at)}, ${day.format(at)}`;
}

let widestClock: string | null = null;

/**
 * The widest clock label this device writes, at any hour, for room that holds
 * whichever time a message ends up showing: the day period, the hour's digits
 * and the separator all vary by locale. Measured once in the app's typeface
 * where the browser can measure text, else the longest.
 */
export function courierWidestClockLabel(): string {
  if (widestClock !== null) return widestClock;
  const labels = Array.from({ length: 24 }, (_unused, hour) =>
    clockFormat.format(new Date(2001, 0, 1, hour, 58)),
  );
  const measure = textMeasure();
  widestClock = labels.reduce((widest, label) =>
    measure(label) > measure(widest) ? label : widest,
  );
  return widestClock;
}

/** Text width in the app's typeface, or length where nothing can measure it. */
function textMeasure(): (label: string) => number {
  const context =
    typeof OffscreenCanvas === "undefined"
      ? null
      : new OffscreenCanvas(1, 1).getContext("2d");
  if (context === null) return (label) => label.length;
  context.font = `12px ${getComputedStyle(document.body).fontFamily}`;
  return (label) => context.measureText(label).width;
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
