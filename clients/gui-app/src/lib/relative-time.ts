import { createLocalDateFormatter } from "@/lib/local-date-formatter";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { startVisibleInterval } from "@/lib/dom/visible-interval";

const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;
// Where the compact ladder stops counting weeks and shows a date instead.
const COMPACT_WEEKS_CUTOFF_MS = 4 * WEEK_MS;

/**
 * A shared ticking clock: one `setInterval` for every component subscribed to
 * it, so a popover with 20 rows pays one timer - not 20. `tick` increments on
 * each fire; `useSyncExternalStore` wakes only the components that subscribed
 * to THIS clock, so sibling rows reading a different cadence (or none) are not
 * re-rendered.
 *
 * Both cadences share this lifecycle so a sampling or cleanup fix applies to
 * each of them.
 */
interface SharedClock {
  /** For `useSyncExternalStore`'s subscribe argument. Starts the interval on
   *  the first listener and stops it when the last one leaves. */
  readonly subscribe: (listener: () => void) => () => void;
  /**
   * Monotonic tick count. The coalesced refresh compares it and the clock's
   * pins count it; no hook renders from it (see {@link sampledNow}).
   */
  readonly getSnapshot: () => number;
  /**
   * The instant sampled at construction, subscription, or the last fire - and
   * the snapshot hooks pass to `useSyncExternalStore` when displaying time, so
   * each one renders from the value that call RETURNS.
   *
   * Return time through the snapshot. The React Compiler can memoize a separate
   * clock read on the hook's other inputs and leave a countdown frozen across
   * ticks.
   */
  readonly sampledNow: () => number;
  /**
   * Re-take the sample now, and wake every subscriber if it moved.
   *
   * For a consumer whose INPUT changed rather than its subscription.
   * `subscribe` corrects a newcomer's first render, but a mounted countdown
   * handed a new deadline mid-tick renders it against the last fire's
   * sample, up to one interval old. Ignore backward clock jumps to avoid
   * spurious notifications.
   */
  readonly resample: () => void;
}

// Each clock owns its sample to isolate fake-timer tests.
// Resample on startup, but leave startup notification to `subscribe` to avoid
// duplicate notifications on a cold start.
/**
 * Exported for the subscribe-cost pin in `__tests__/relative-time.test.ts`.
 * Measure listener calls directly on mass mount. React batching can hide
 * quadratic work.
 */
export function createSharedClock(intervalMs: number): SharedClock {
  let tick = 0;
  let stopVisible: (() => void) | null = null;
  // Sampled at construction so the first render of a consumer has a valid
  // value before `useSyncExternalStore`'s subscribe effect runs. Re-sampled on
  // every interval fire and whenever the clock is (re)started.
  let sampledNow = Date.now();
  const listeners = new Set<() => void>();
  let refreshGeneration = 0;
  let pendingRefreshGeneration: number | null = null;
  let lastNotifiedTick = tick;

  const notifyListeners = (): void => {
    lastNotifiedTick = tick;
    for (const listener of listeners) {
      listener();
    }
  };

  const notifySubscriptionRefresh = (): void => {
    if (pendingRefreshGeneration !== null) return;
    const generation = ++refreshGeneration;
    pendingRefreshGeneration = generation;
    // One immediate sweep preserves correction of an already-mounted sibling.
    // Further subscriptions refresh their snapshot synchronously, but share
    // one trailing sweep of the final sample at the next microtask checkpoint.
    // N mounts therefore cost at most two sweeps, even across N milliseconds.
    queueMicrotask(() => {
      if (pendingRefreshGeneration !== generation) return;
      pendingRefreshGeneration = null;
      if (lastNotifiedTick !== tick) notifyListeners();
    });
    notifyListeners();
  };

  const startIfNeeded = (): void => {
    if (stopVisible !== null) return;
    sampledNow = Date.now();
    stopVisible = startVisibleInterval({
      tick: () => {
        tick += 1;
        sampledNow = Date.now();
        notifyListeners();
      },
      intervalMs,
      fireOnShow: true,
    });
  };

  const stopIfIdle = (): void => {
    if (listeners.size > 0) return;
    // A queued microtask cannot be cancelled. Invalidate its generation so it
    // cannot notify a later batch after this clock has stopped and restarted.
    pendingRefreshGeneration = null;
    if (stopVisible === null) return;
    stopVisible();
    stopVisible = null;
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      // Capture BEFORE startIfNeeded: its resample would otherwise hide the
      // change from the snapshot guard and leave the first render one tick
      // stale. The comparison must use the sample that render actually saw.
      const sampleTheRenderSaw = sampledNow;
      startIfNeeded();
      // The first render may have read a sample from before a long idle.
      // Correct it synchronously so `useSyncExternalStore` sees the new
      // snapshot when it checks after subscribing. The tick tells the trailing
      // sweep whether existing listeners still need the latest sample. Only
      // notify for forward progress so a backward clock jump cannot trigger
      // repeated sweeps.
      const now = Date.now();
      if (now > sampleTheRenderSaw) {
        sampledNow = now;
        tick += 1;
        notifySubscriptionRefresh();
      }
      return () => {
        listeners.delete(listener);
        stopIfIdle();
      };
    },
    getSnapshot: () => tick,
    sampledNow: () => sampledNow,
    resample: () => {
      const now = Date.now();
      if (now <= sampledNow) return;
      sampledNow = now;
      tick += 1;
      notifyListeners();
    },
  };
}

// The long clock: every relative timestamp, reset countdown and "far reset"
// decision in the app. Minute resolution is what those labels change at.
const minuteClock = createSharedClock(MINUTE_MS);
const { subscribe } = minuteClock;
const sampledNowOf = minuteClock.sampledNow;

/** Subscribe to the shared 60s clock for leaf timestamp hooks. */
export const subscribeMinuteClock = subscribe;
/** Current sample of the shared 60s clock, for `useSyncExternalStore`. */
export const sampledMinuteNow = sampledNowOf;

/**
 * Keep the grace countdown on its own 1s clock so it never repaints transcript
 * timestamps every second. The interval stops with the last subscriber.
 */
const secondClock = createSharedClock(SECOND_MS);

/**
 * Pure bucketed relative-time formatter.
 *
 * Clamp negative deltas to zero so future timestamps from clock skew read as
 * "Just now".
 */
export function formatRelativeTimestamp(
  createdAt: number,
  now: number,
): string {
  const diffMs = Math.max(0, now - createdAt);
  const minutes = Math.floor(diffMs / MINUTE_MS);
  const hours = Math.floor(diffMs / HOUR_MS);
  const days = Math.floor(diffMs / DAY_MS);

  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days === 1) return "Yesterday";
  return formatShortDate(createdAt, now);
}

/** A time inside a sentence: "built just now", "built 4h ago", "built Mar 5". */
export function relativeTimeInSentence(at: number, now: number): string {
  const label = formatRelativeTimestamp(at, now);
  return label === "Just now" || label === "Yesterday"
    ? label.toLowerCase()
    : label;
}

const shortDate = createLocalDateFormatter({ month: "short", day: "numeric" });
const shortDateWithYear = createLocalDateFormatter({
  month: "short",
  day: "numeric",
  year: "numeric",
});

/**
 * "Mar 5", and "Mar 5, 2025" once the date is not in `now`'s year: past a few
 * weeks a bare month and day is as likely last year's as this one's.
 */
function formatShortDate(timestamp: number, now: number): string {
  const date = new Date(timestamp);
  return date.getFullYear() === new Date(now).getFullYear()
    ? shortDate(date)
    : shortDateWithYear(date);
}

/**
 * Omit "ago" to save width in dense rows. Use the largest whole unit until four
 * weeks, when a date is easier to place than a week count. Clock skew clamps to
 * `now`.
 */
export function formatCompactRelativeTime(
  timestamp: number,
  now: number,
): string {
  const diffMs = Math.max(0, now - timestamp);
  if (diffMs < MINUTE_MS) return "now";
  if (diffMs < HOUR_MS) return `${Math.floor(diffMs / MINUTE_MS)}m`;
  if (diffMs < DAY_MS) return `${Math.floor(diffMs / HOUR_MS)}h`;
  if (diffMs < WEEK_MS) return `${Math.floor(diffMs / DAY_MS)}d`;
  if (diffMs < COMPACT_WEEKS_CUTOFF_MS) {
    return `${Math.floor(diffMs / WEEK_MS)}w`;
  }
  return formatShortDate(timestamp, now);
}

/**
 * `formatCompactRelativeTime` bound to the shared 60s clock. Same leaf-component
 * guidance as {@link useRelativeTimestamp}: call it from a small leaf so the
 * tick repaints the label rather than its surrounding row.
 */
export function useCompactRelativeTime(timestamp: number): string {
  const now = useSyncExternalStore(subscribe, sampledNowOf, sampledNowOf);
  return formatCompactRelativeTime(timestamp, now);
}

/**
 * Subscribes the calling component to the shared 60s tick clock and returns
 * the current bucketed label for `createdAt`. Intended to be called from a
 * small leaf component (e.g. `<NotificationTimestamp />`) so the surrounding
 * list row does not re-render when the clock ticks.
 */
export function useRelativeTimestamp(createdAt: number): string {
  const now = useSyncExternalStore(subscribe, sampledNowOf, sampledNowOf);
  return formatRelativeTimestamp(createdAt, now);
}

export function useSampledNow(): number {
  return useSampledNowForDisplay(true);
}

const noDisplayedTime = (): number => 0;

/**
 * Return the current minute sample when the view has a time to display,
 * otherwise a stable zero. Keep the subscription in both states so mounting
 * still refreshes sibling labels, and showing a time reads their same sample.
 */
export function useSampledNowForDisplay(displaysTime: boolean): number {
  const snapshot = displaysTime ? sampledNowOf : noDisplayedTime;
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

const noClockSubscription = (): (() => void) => () => {};

/** Reuse the minute clock only while a caller has a reading to expire. */
export function useSampledNowWhen(enabled: boolean): number {
  return useSyncExternalStore(
    enabled ? subscribe : noClockSubscription,
    sampledNowOf,
    sampledNowOf,
  );
}

/**
 * Pure future-facing countdown formatter, the mirror of
 * `formatRelativeTimestamp` for a reset time instead of a creation time.
 *
 * Buckets: `${n}s` (<1m away) / `${n}m` / `${h}h ${m}m` (m omitted when 0) /
 * `${d}d`. A past `resetsAt` (clock skew, or the window rolled over between
 * fetch and render) clamps to "0s" rather than a negative duration.
 */
export function formatResetCountdown(resetsAt: number, now: number): string {
  const diffMs = Math.max(0, resetsAt - now);
  const minutes = Math.floor(diffMs / MINUTE_MS);
  if (minutes < 1) {
    if (diffMs === 0) return "0s";
    const seconds = Math.max(1, Math.floor(diffMs / SECOND_MS));
    return `${seconds}s`;
  }
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours < 24) {
    return remainingMinutes > 0
      ? `${hours}h ${remainingMinutes}m`
      : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

/**
 * Subscribes to the shared 60s tick clock and returns the current countdown
 * label for `resetsAt` (epoch-ms), or `null` when there is nothing to count
 * down to. Shares the same clock `useRelativeTimestamp` uses, so a popover
 * showing several rate-limit windows alongside relative message timestamps
 * still pays for only one interval.
 */
export function useResetCountdown(resetsAt: number | null): string | null {
  const now = useSyncExternalStore(subscribe, sampledNowOf, sampledNowOf);
  if (resetsAt === null) return null;
  return formatResetCountdown(resetsAt, now);
}

/**
 * Whether a reset is far enough away that an absolute calendar date/time reads
 * better than a relative countdown ("Resets in 3d" is too coarse to act on).
 * Based on the real time remaining rather than a window's nominal duration:
 * some windows (e.g. Claude's per-model `modelScoped` buckets) carry no
 * `durationMinutes`.
 */
export function isFarReset(resetsAt: number, now: number): boolean {
  return resetsAt - now >= DAY_MS;
}

/**
 * Subscribes to the shared 60s tick clock and returns whether `resetsAt` is
 * currently far enough away to warrant an absolute calendar date/time over
 * `formatResetCountdown` - `false` for a `null` resetsAt (nothing to compare).
 * Reactive so a window that crosses the
 * one-day threshold while the popover is open flips from absolute to relative
 * display without a remount.
 */
export function useIsFarReset(resetsAt: number | null): boolean {
  const now = useSyncExternalStore(subscribe, sampledNowOf, sampledNowOf);
  if (resetsAt === null) return false;
  return isFarReset(resetsAt, now);
}

/**
 * Exact reset time as weekday + time (e.g. "Sat 3:35 AM"), for windows where
 * a relative countdown ("Resets in 3d") is too coarse to act on. Drops the
 * calendar date on purpose: these windows reset within the next 7 days, so
 * the weekday alone disambiguates it, and the shorter string reads better in
 * a tight row. `hour12: true` is explicit rather than left to locale default
 * so the AM/PM designator always renders. A pure function, not a hook: unlike
 * a relative countdown, an absolute time string doesn't go stale as time
 * passes, so it doesn't need to subscribe to the shared tick clock.
 */
export function formatResetDateTime(resetsAt: number): string {
  const date = new Date(resetsAt);
  const weekday = date.toLocaleDateString(undefined, { weekday: "short" });
  const time = date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  return `${weekday} ${time}`;
}

/**
 * A PAST instant as an absolute date and time (e.g. "Aug 14, 3:42 PM"), for
 * prose that states when something happened.
 *
 * An absolute stamp stays accurate without subscribing the chat tile to a clock
 * that would repaint the transcript every minute.
 *
 * The year is omitted: these read alongside content the reader already places
 * in time, and the compact form is what fits in a sentence.
 */
export function formatAbsoluteDateTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

/**
 * How much of the clock a message stamp spells out. The transcript row shows
 * minutes; the assistant footer's hover card shows seconds, where it sits
 * beside a duration that is itself second-precise.
 */
type MessageTimePrecision = "minute" | "second";

/**
 * Whether two epoch-ms instants fall on the same day in the VIEWER's timezone.
 *
 * Compared part by part rather than through a formatted string: the calendar
 * parts are what the decision is about, and going through a formatter would
 * tie "is this today" to a display format that is free to change.
 */
function isSameLocalDay(a: number, b: number): boolean {
  const dateA = new Date(a);
  const dateB = new Date(b);
  return (
    dateA.getFullYear() === dateB.getFullYear() &&
    dateA.getMonth() === dateB.getMonth() &&
    dateA.getDate() === dateB.getDate()
  );
}

// Date.toLocaleTimeString with options creates a formatter for each call.
// Share it across rows with the same sample, without pinning the viewer's
// default locale or time zone across clock updates.
const messageClocks = new Map<
  MessageTimePrecision,
  { sample: number; formatter: Intl.DateTimeFormat }
>();

function messageClock(sample: number, precision: MessageTimePrecision) {
  const cached = messageClocks.get(precision);
  if (cached?.sample === sample) return cached.formatter;
  const formatter = new Intl.DateTimeFormat(
    undefined,
    precision === "second"
      ? { hour: "numeric", minute: "2-digit", second: "2-digit" }
      : { hour: "numeric", minute: "2-digit" },
  );
  messageClocks.set(precision, { sample, formatter });
  return formatter;
}

function formatDayScopedTime(
  timestamp: number,
  now: number,
  formatter: Intl.DateTimeFormat,
): string {
  const date = new Date(timestamp);
  // Intl.format throws for an invalid instant. Date returned "Invalid Date".
  const time = Number.isNaN(date.getTime())
    ? date.toString()
    : formatter.format(date);
  if (isSameLocalDay(timestamp, now)) return time;
  return `${formatShortDate(timestamp, now)}, ${time}`;
}

/**
 * A transcript row's own clock time, scoped to the day it happened on: the
 * time alone when that day is today ("3:45 PM"), a short date ahead of it
 * otherwise ("Sep 8, 3:45 PM").
 *
 * Absolute rather than relative on purpose. A chat is read as a timeline, and
 * "2m ago" both churns every minute and makes two adjacent messages read
 * identically; a clock time never goes stale and can be compared between rows.
 * The date is dropped for today because that is the common case and the
 * prefix would be noise on every row of a session held in one sitting - but it
 * is never dropped otherwise, since these chats routinely span days.
 *
 * Pure, taking `now` as an argument. {@link useMessageTime} is the reactive
 * form for a component that must survive a day rollover.
 */
export function formatMessageTime(timestamp: number, now: number): string {
  return formatDayScopedTime(timestamp, now, messageClock(now, "minute"));
}

/**
 * {@link formatMessageTime} with seconds, for the roomy detail surfaces (the
 * assistant footer's hover card) where the extra precision is readable and
 * the neighbouring duration is already stated to the second.
 */
export function formatMessageTimeWithSeconds(
  timestamp: number,
  now: number,
): string {
  return formatDayScopedTime(timestamp, now, messageClock(now, "second"));
}

/**
 * When something came, for a narrow column of a list: the time alone today,
 * then "Yesterday", then the date.
 */
export function formatTimeOrDay(timestamp: number, now: number): string {
  if (isSameLocalDay(timestamp, now)) return formatMessageTime(timestamp, now);
  const today = new Date(now);
  const yesterday = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - 1,
  );
  return isSameLocalDay(timestamp, yesterday.getTime())
    ? "Yesterday"
    : formatShortDate(timestamp, now);
}

/**
 * Whether `timestamp` names an instant a message stamp can render at all.
 *
 * A persisted row can carry a number no `Date` represents - `8.64e15 + 1` is
 * perfectly finite and still out of range - and `toISOString()` THROWS on one
 * rather than producing "Invalid Date", so the stamp renders nothing for it.
 * That decision has to be readable from outside the component: a call site
 * drawing its own separator beside the stamp cannot see a `null` return, and
 * would otherwise leave a lone " · " after the sender label. Exported so the
 * separator and the stamp are decided by one predicate instead of two that
 * can drift.
 */
export function hasRenderableMessageTime(timestamp: number): boolean {
  return !Number.isNaN(new Date(timestamp).getTime());
}

const fullTimestamp = createLocalDateFormatter({
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});

/**
 * The unabridged form of a message stamp - weekday, full date, year and time
 * to the second - for the hover label behind {@link formatMessageTime}'s
 * day-scoped one.
 */
export function formatFullTimestamp(timestamp: number): string {
  return fullTimestamp(new Date(timestamp));
}

interface MessageDay {
  readonly key: string;
  readonly now: number;
  readonly formatter: Intl.DateTimeFormat;
}

let lastMessageDay: { sample: number; day: MessageDay } | undefined;

// A new subscription can resample the clock on every scroll. A stamp
// already drawn only needs to change on a local day or format change.
function sampledMessageDay(): MessageDay {
  const sample = sampledNowOf();
  if (lastMessageDay?.sample === sample) return lastMessageDay.day;
  const formatter = messageClock(sample, "minute");
  const key = JSON.stringify([
    new Date(sample).toDateString(),
    formatter.resolvedOptions(),
  ]);
  const day =
    lastMessageDay?.day.key === key
      ? lastMessageDay.day
      : { key, now: sample, formatter };
  lastMessageDay = { sample, day };
  return day;
}

export function useMessageTime(timestamp: number): string {
  // Use the returned snapshot for both inputs so the React Compiler
  // cannot cache the first label across midnight or a time zone change.
  const day = useSyncExternalStore(
    subscribe,
    sampledMessageDay,
    sampledMessageDay,
  );
  return formatDayScopedTime(timestamp, day.now, day.formatter);
}

/**
 * Full calendar form for roomy surfaces such as Settings, where the explicit
 * date is more useful than the popover's compact weekday-only label.
 */
export function formatResetFullDateTime(resetsAt: number): string {
  return new Date(resetsAt).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

/**
 * Bare wall-clock time - "3:00 PM".
 *
 * The time half of {@link formatWaitTime}, which is what a fallback surface
 * calls: on its own this is only correct for a moment less than a day away.
 * `hour12` is explicit rather than left to the locale so the AM/PM designator
 * always renders - without it "3:00" is ambiguous in exactly the case the card
 * exists for.
 *
 * Pure, not a hook: an absolute time does not go stale.
 */
export function formatClockTime(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

/**
 * A fallback wait or reset time - "3:00 PM" while it is less than a day away,
 * "Sat 3:00 PM" once it is further.
 *
 * Use this 12-hour format across fallback surfaces. The Claude wake row has its
 * own 24-hour `formatWakeupTime`.
 *
 * Add the weekday at a day or more. A clock alone could suggest the next
 * occurrence. The default wait is six hours, but settings allow seven days and
 * errors can name resets beyond that cap.
 *
 * Accept `now` so renderers can pass the shared minute clock and stay pure.
 */
export function formatWaitTime(at: number, now: number): string {
  return isFarReset(at, now) ? formatResetDateTime(at) : formatClockTime(at);
}

/**
 * What the grace card renders once the countdown has run out.
 *
 * Deliberately not "0s". The deadline is the HOST's, and this countdown is
 * presentational: the two clocks drift, the frame announcing the switch takes a
 * moment to arrive, and a card reading "0s" for three seconds is asserting
 * something the user can see is false. "Any moment now" is true across the
 * whole of that window and needs no accuracy the client does not have.
 */
export const GRACE_COUNTDOWN_IMMINENT = "any moment now";

/**
 * Seconds-resolution countdown to a grace deadline, for the fallback card.
 *
 * `${n}s` below a minute, `${m}m ${s}s` above it (seconds dropped on the
 * minute), and {@link GRACE_COUNTDOWN_IMMINENT} at or past the deadline. The
 * two-part form exists because the grace window is a user setting bounded at
 * five minutes, not a fixed twelve seconds.
 *
 * Remaining time rounds UP: a card showing "1s" for the last whole second and
 * then "any moment now" reads correctly, whereas rounding down shows "0s" for a
 * second before the deadline is actually reached - the small lie this whole
 * formatter is shaped to avoid.
 */
export function formatGraceCountdown(deadline: number, now: number): string {
  const remainingMs = deadline - now;
  if (remainingMs <= 0) return GRACE_COUNTDOWN_IMMINENT;
  const seconds = Math.ceil(remainingMs / SECOND_MS);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return remainingSeconds > 0
    ? `${minutes}m ${remainingSeconds}s`
    : `${minutes}m`;
}

/**
 * {@link formatGraceCountdown} bound to the shared 1s clock, or `null` when
 * there is no deadline to count down to.
 *
 * `null` is a real state rather than a missing one and the caller must render
 * for it: the pending-fallback DTO's `deadline` is null for an effect phase
 * that is due now, for a `choosing` window a menu has frozen, and for a state
 * with no timer at all. In none of those is there a time to show.
 *
 * Call from a leaf so a one-second tick repaints just the countdown.
 */
export function useGraceCountdown(deadline: number | null): string | null {
  const state = useGraceCountdownState(deadline);
  return state === null ? null : state.label;
}

/** A grace countdown's label and how much of it is left, from one clock sample. */
export interface GraceCountdownState {
  readonly label: string;
  /** Milliseconds left at this sample, clamped at zero. */
  readonly remainingMs: number;
}

/**
 * {@link useGraceCountdown} with the number behind the label, for a surface
 * that draws the countdown as well as saying it (the routing card's drain
 * bar).
 *
 * Both halves come from the SAME `useSyncExternalStore` return, and that is
 * the whole contract: a render-time read of the clock is memoized on the
 * deadline under the React Compiler, so a bar sized from a second read would
 * freeze at its first width while the label beside it kept ticking.
 */
export function useGraceCountdownState(
  deadline: number | null,
): GraceCountdownState | null {
  const sampled = useSyncExternalStore(
    secondClock.subscribe,
    secondClock.sampledNow,
    secondClock.sampledNow,
  );
  // The drain bar latches the largest remainder it sees. A sample from before
  // mount can be minutes old after idle and inflate that maximum before
  // `subscribe` corrects it.
  const [mountedAt] = useState(() => Date.now());
  const now = Math.max(sampled, mountedAt);
  // A changed deadline can land between ticks on an already mounted card.
  // Resample in a layout effect so the new countdown is correct before paint.
  useLayoutEffect(() => {
    secondClock.resample();
  }, [deadline]);
  if (deadline === null) return null;
  return {
    label: formatGraceCountdown(deadline, now),
    remainingMs: Math.max(0, deadline - now),
  };
}
