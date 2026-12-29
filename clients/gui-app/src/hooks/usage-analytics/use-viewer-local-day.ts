import { useSyncExternalStore } from "react";
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";

export interface ViewerLocalDay {
  readonly date: string;
  readonly timezone: string;
}

const LOCAL_DAY_CHECK_INTERVAL_MS = 60_000;

function readViewerLocalDay(): ViewerLocalDay {
  const timezone = getViewerTimeZone();
  const date = lastNCalendarDays(1, timezone, Date.now())[0] ?? "";
  return { date, timezone };
}

function sameViewerLocalDay(a: ViewerLocalDay, b: ViewerLocalDay): boolean {
  return a.date === b.date && a.timezone === b.timezone;
}

let currentDay: ViewerLocalDay = readViewerLocalDay();
const listeners = new Set<() => void>();
let stopClock: (() => void) | null = null;

function syncViewerLocalDay(): void {
  const next = readViewerLocalDay();
  if (sameViewerLocalDay(currentDay, next)) return;
  currentDay = next;
  for (const listener of listeners) {
    listener();
  }
}

function startSharedClock(): void {
  if (stopClock !== null) return;
  syncViewerLocalDay();
  const stopInterval = startVisibleInterval({
    tick: syncViewerLocalDay,
    intervalMs: LOCAL_DAY_CHECK_INTERVAL_MS,
    fireOnShow: true,
  });
  window.addEventListener("focus", syncViewerLocalDay);
  stopClock = () => {
    stopInterval();
    window.removeEventListener("focus", syncViewerLocalDay);
  };
}

function stopSharedClockIfIdle(): void {
  if (listeners.size > 0 || stopClock === null) return;
  stopClock();
  stopClock = null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  startSharedClock();
  return () => {
    listeners.delete(listener);
    stopSharedClockIfIdle();
  };
}

function getSnapshot(): ViewerLocalDay {
  // Refresh lazily when unsubscribed so a freshly mounted surface (or test
  // after changing system time) observes the current date on its first render.
  if (listeners.size === 0) {
    const next = readViewerLocalDay();
    if (!sameViewerLocalDay(currentDay, next)) currentDay = next;
  }
  return currentDay;
}

/**
 * Tracks the viewer's current local calendar date and IANA timezone on one
 * shared clock, checking every minute while visible, on hide-to-show resume,
 * and on window focus. All mounted observers roll over together on the same
 * tick and re-render only when the local date or timezone changes.
 */
export function useViewerLocalDay(): ViewerLocalDay {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
