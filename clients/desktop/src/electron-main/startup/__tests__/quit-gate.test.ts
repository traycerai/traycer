import { describe, expect, it, vi } from "vitest";
import {
  QUIT_STATE_FLUSH_TIMEOUT_MS,
  QuitGate,
  type QuitGateTimer,
} from "../quit-gate";

async function turn(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

interface ScheduledQuit {
  readonly delayMs: number;
  readonly callback: () => void;
  cancelled: boolean;
}

function scheduleQuit(
  timers: ScheduledQuit[],
): (delayMs: number, callback: () => void) => QuitGateTimer {
  return (delayMs, callback) => {
    const timer: ScheduledQuit = { delayMs, callback, cancelled: false };
    timers.push(timer);
    return {
      cancel: () => {
        timer.cancelled = true;
      },
    };
  };
}

describe("QuitGate", () => {
  it("quits once, only after a held state flush resolves", async () => {
    const held: { release: (() => void) | null } = { release: null };
    const flush = new Promise<void>((resolve) => {
      held.release = () => {
        resolve();
      };
    });
    const timers: ScheduledQuit[] = [];
    const quit = vi.fn();
    const onFlushTimeout = vi.fn();
    const gate = new QuitGate({
      flushState: () => flush,
      flushDesktopState: () => Promise.resolve(),
      flushTimeoutMs: QUIT_STATE_FLUSH_TIMEOUT_MS,
      schedule: scheduleQuit(timers),
      onFlushTimeout,
      quit,
    });

    expect(gate.isAuthorized()).toBe(false);
    gate.release(Promise.resolve());
    await turn();
    expect(quit).not.toHaveBeenCalled();
    expect(onFlushTimeout).not.toHaveBeenCalled();
    expect(gate.isAuthorized()).toBe(false);
    expect(timers).toHaveLength(1);
    const timer = timers[0];
    if (timer === undefined) throw new Error("flush timer was not scheduled");
    expect(timer.delayMs).toBe(QUIT_STATE_FLUSH_TIMEOUT_MS);
    expect(timer.cancelled).toBe(true);

    gate.release(Promise.resolve());
    await turn();
    expect(quit).not.toHaveBeenCalled();
    expect(timers).toHaveLength(1);
    expect(gate.isAuthorized()).toBe(false);

    const releaseFlush = held.release;
    if (releaseFlush === null) throw new Error("flush did not start");
    releaseFlush();
    await turn();
    expect(quit).toHaveBeenCalledTimes(1);
    expect(onFlushTimeout).not.toHaveBeenCalled();
    expect(timer.cancelled).toBe(true);
    expect(gate.isAuthorized()).toBe(true);
  });

  it("quits once after the desktop-state flush bound when that flush never resolves", async () => {
    const timers: ScheduledQuit[] = [];
    const quit = vi.fn();
    const onFlushTimeout = vi.fn();
    const gate = new QuitGate({
      flushState: () => Promise.resolve(),
      flushDesktopState: () => new Promise<void>(() => undefined),
      flushTimeoutMs: QUIT_STATE_FLUSH_TIMEOUT_MS,
      schedule: scheduleQuit(timers),
      onFlushTimeout,
      quit,
    });

    expect(QUIT_STATE_FLUSH_TIMEOUT_MS).toBe(5_000);
    gate.release(Promise.resolve());
    await turn();
    expect(quit).not.toHaveBeenCalled();
    expect(onFlushTimeout).not.toHaveBeenCalled();
    expect(gate.isAuthorized()).toBe(false);
    expect(timers).toHaveLength(1);
    const timer = timers[0];
    if (timer === undefined) throw new Error("flush timer was not scheduled");
    expect(timer.delayMs).toBe(QUIT_STATE_FLUSH_TIMEOUT_MS);
    expect(timer.cancelled).toBe(false);

    timer.callback();
    await turn();
    expect(onFlushTimeout).toHaveBeenCalledTimes(1);
    expect(quit).toHaveBeenCalledTimes(1);
    expect(gate.isAuthorized()).toBe(true);

    gate.release(Promise.resolve());
    await turn();
    expect(onFlushTimeout).toHaveBeenCalledTimes(1);
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it("waits out a held shell flush after the desktop-state bound elapses", async () => {
    const held: { release: (() => void) | null } = { release: null };
    const flush = new Promise<void>((resolve) => {
      held.release = () => {
        resolve();
      };
    });
    const timers: ScheduledQuit[] = [];
    const quit = vi.fn();
    const onFlushTimeout = vi.fn();
    const gate = new QuitGate({
      flushState: () => flush,
      flushDesktopState: () => new Promise<void>(() => undefined),
      flushTimeoutMs: QUIT_STATE_FLUSH_TIMEOUT_MS,
      schedule: scheduleQuit(timers),
      onFlushTimeout,
      quit,
    });

    gate.release(Promise.resolve());
    await turn();
    expect(quit).not.toHaveBeenCalled();
    expect(onFlushTimeout).not.toHaveBeenCalled();
    expect(gate.isAuthorized()).toBe(false);
    expect(timers).toHaveLength(1);
    const timer = timers[0];
    if (timer === undefined) throw new Error("flush timer was not scheduled");
    expect(timer.delayMs).toBe(QUIT_STATE_FLUSH_TIMEOUT_MS);

    timer.callback();
    await turn();
    expect(onFlushTimeout).toHaveBeenCalledTimes(1);
    expect(quit).not.toHaveBeenCalled();
    expect(gate.isAuthorized()).toBe(false);

    const releaseFlush = held.release;
    if (releaseFlush === null) throw new Error("flush did not start");
    releaseFlush();
    await turn();
    expect(quit).toHaveBeenCalledTimes(1);
    expect(onFlushTimeout).toHaveBeenCalledTimes(1);
    expect(gate.isAuthorized()).toBe(true);
  });
});
