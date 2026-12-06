import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appServerClock,
  startAppServerClockMonitor,
} from "@/lib/clock/app-server-clock";

const SEVEN_HOURS_MS = 7 * 3_600_000;
const TICK_INTERVAL_MS = 10_000;

function recordOffset(offsetMs: number): void {
  appServerClock.recordServerTimeMs(Date.now() + offsetMs, Date.now());
}

describe("startAppServerClockMonitor", () => {
  let stopMonitor: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    // The app-wide tracker has no reset API; return it to `ok`.
    recordOffset(0);
    stopMonitor = startAppServerClockMonitor();
  });

  afterEach(() => {
    stopMonitor();
    recordOffset(0);
    vi.useRealTimers();
  });

  it("holds no interval while the verdict is ok", () => {
    expect(appServerClock.currentState().verdict).toBe("ok");
    expect(vi.getTimerCount()).toBe(0);

    recordOffset(60_000);

    expect(vi.getTimerCount()).toBe(0);
  });

  it("arms the interval when the verdict becomes skewed and clears it when it leaves", () => {
    recordOffset(-SEVEN_HOURS_MS);
    expect(appServerClock.currentState().verdict).toBe("skewed");
    expect(vi.getTimerCount()).toBe(1);

    recordOffset(0);

    expect(appServerClock.currentState().verdict).toBe("ok");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("arms at once when started while already skewed", () => {
    stopMonitor();
    recordOffset(-SEVEN_HOURS_MS);
    expect(vi.getTimerCount()).toBe(0);

    stopMonitor = startAppServerClockMonitor();

    expect(vi.getTimerCount()).toBe(1);
  });

  it("clears the interval on teardown", () => {
    recordOffset(-SEVEN_HOURS_MS);
    expect(vi.getTimerCount()).toBe(1);

    stopMonitor();

    expect(vi.getTimerCount()).toBe(0);
  });

  it("notices a wall-clock fix while skewed and publishes recovery", () => {
    recordOffset(-SEVEN_HOURS_MS);
    let recoveries = 0;
    const unsubscribe = appServerClock.subscribeToRecovery(() => {
      recoveries += 1;
    });

    // The user sets the clock back 7h; monotonic time is untouched.
    vi.setSystemTime(Date.now() - SEVEN_HOURS_MS);
    vi.advanceTimersByTime(TICK_INTERVAL_MS);
    unsubscribe();

    expect(appServerClock.currentState().verdict).toBe("ok");
    expect(recoveries).toBe(1);
  });

  it("does not apply a jump from before it was armed", () => {
    stopMonitor();
    appServerClock.noteWallClockTick();
    vi.setSystemTime(Date.now() - SEVEN_HOURS_MS);
    recordOffset(-SEVEN_HOURS_MS);

    stopMonitor = startAppServerClockMonitor();
    vi.advanceTimersByTime(TICK_INTERVAL_MS);

    expect(appServerClock.currentState().verdict).toBe("skewed");
  });
});
