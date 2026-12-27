import { useSyncExternalStore } from "react";
import { sampledMinuteNow, subscribeMinuteClock } from "@/lib/relative-time";

const MINUTE_MS = 60 * 1000;
// Allow a minute of clock skew plus one interval of the shared minute clock.
// Otherwise a new bubble can switch from a day and clock to "Just now" as
// the first reply arrives, shifting the text beside the timestamp.
const MAX_CLOCK_LEAD_MS = 2 * MINUTE_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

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

/**
 * Day and clock together: "Today at 1:33 AM", "Yesterday at 3:21 PM",
 * "Tomorrow at 12:02 AM", "Friday at 3:21 PM", or "Dec 20 at 3:21 PM".
 */
export function courierDayClockLabel(at: number, now: number): string {
  const days = localDaysAgo(at, now);
  if (days < 0) {
    const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
    const day =
      days === -1
        ? "Tomorrow"
        : (sameYear ? shortDateFormat : yearDateFormat).format(at);
    return `${day} at ${courierClockLabel(at)}`;
  }
  return `${courierDayLabel(at, now)} at ${courierClockLabel(at)}`;
}

/**
 * Slack-style message timestamp: relative under an hour ("Just now",
 * "1 minute ago", "4 minutes ago"), then day and clock ("Today at 1:33 AM",
 * "Yesterday at 3:21 PM", "Friday at 3:21 PM", "Dec 20 at 3:21 PM").
 */
export function courierBubbleTimeLabel(at: number, now: number): string {
  const diffMs = now - at;
  if (diffMs >= -MAX_CLOCK_LEAD_MS && diffMs < HOUR_MS) {
    const minutes = Math.floor(Math.max(0, diffMs) / MINUTE_MS);
    if (minutes < 1) return "Just now";
    return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
  }
  return courierDayClockLabel(at, now);
}

/**
 * {@link courierBubbleTimeLabel} bound to the shared 60s clock. Because
 * `useSyncExternalStore` compares the returned string with `Object.is`, only
 * timestamps whose visible label changes (under an hour old, or crossing
 * midnight) re-render on a tick.
 */
export function useCourierBubbleTimeLabel(at: number | null): string | null {
  return useSyncExternalStore(
    subscribeMinuteClock,
    () => (at === null ? null : courierBubbleTimeLabel(at, sampledMinuteNow())),
    () => (at === null ? null : courierBubbleTimeLabel(at, sampledMinuteNow())),
  );
}
