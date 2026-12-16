import { scheduleStartupSurfaces } from "./startup-idle";
import { appLogger } from "@/lib/logger";

/**
 * A window's start as INFO lines, which is all a packaged desktop writes: its
 * first contentful paint and the first composer editor to be ready. Each is
 * written once per window, as ms since the window's navigation began, and
 * carries nothing else.
 */
let composerReadyMarked = false;

export function markStartupFirstPaint(): void {
  if (
    typeof PerformanceObserver === "undefined" ||
    !PerformanceObserver.supportedEntryTypes.includes("paint")
  )
    return;
  const observer = new PerformanceObserver((list) => {
    const paint = list.getEntriesByName("first-contentful-paint").at(0);
    if (paint === undefined) return;
    observer.disconnect();
    appLogger.info("[startup] first paint", {
      atMs: Math.round(paint.startTime),
    });
  });
  // `buffered` hands over a paint that happened before this ran.
  observer.observe({ type: "paint", buffered: true });
}

export function markStartupComposerReady(): void {
  if (composerReadyMarked) return;
  composerReadyMarked = true;
  appLogger.info("[startup] first composer ready", {
    atMs: Math.round(performance.now()),
  });
  scheduleStartupSurfaces();
}
