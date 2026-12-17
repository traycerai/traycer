import { act } from "@testing-library/react";
import { vi } from "vitest";

/**
 * Runs the animation frame after an eviction and the task it posts. Under fake
 * timers a `setTimeout(…, 0)` posted from inside a frame callback is due 1 ms
 * later, so the task needs a 1 ms advance rather than 0.
 */
export function advancePastEvictionFrameAndTask(): void {
  vi.advanceTimersToNextFrame();
  vi.advanceTimersByTime(1);
}

/** The same, for a test whose React tree must commit what the release does. */
export function actPastEvictionFrameAndTask(): void {
  act(() => {
    advancePastEvictionFrameAndTask();
  });
}

/** Makes the document report `state` and fires the event the browser would. */
export function setDocumentVisibility(state: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

/** Puts `document.visibilityState` back to what the environment reports. */
export function restoreDocumentVisibility(): void {
  Reflect.deleteProperty(document, "visibilityState");
}
