import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  __resetDocumentVisibilitySubscribersForTests,
  __setBrowserDocumentHiddenForTests,
} from "@/lib/dom/document-visibility";
import {
  startRateLimitPollSchedule,
  type RateLimitPollSchedule,
} from "@/lib/rate-limits/rate-limit-poll-schedule";

const INTERVAL_MS = 15 * 60_000;
const ONE_MINUTE_MS = 60_000;

interface HeldWave {
  readonly resolve: () => void;
  readonly reject: () => void;
}

describe("startRateLimitPollSchedule", () => {
  let started: RateLimitPollSchedule | null;
  let wave: Mock<() => Promise<void>>;
  const held: HeldWave[] = [];

  function start(): RateLimitPollSchedule {
    started = startRateLimitPollSchedule({ wave, intervalMs: INTERVAL_MS });
    return started;
  }

  // The next wave stays running until the test settles it.
  function holdWaves(): void {
    wave.mockImplementation(
      () =>
        new Promise<void>((resolve, reject) => {
          held.push({ resolve, reject: () => reject(new Error("wave")) });
        }),
    );
  }

  beforeEach(() => {
    vi.useFakeTimers();
    __setBrowserDocumentHiddenForTests(false);
    started = null;
    held.length = 0;
    wave = vi.fn<() => Promise<void>>(() => Promise.resolve());
  });

  afterEach(() => {
    started?.dispose();
    __setBrowserDocumentHiddenForTests(false);
    __resetDocumentVisibilitySubscribersForTests();
    vi.useRealTimers();
  });

  it("runs a wave at each interval boundary and not before the first", async () => {
    start();

    await vi.advanceTimersByTimeAsync(INTERVAL_MS - 1);
    expect(wave).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(wave).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(wave).toHaveBeenCalledTimes(2);
  });

  it("runs a wave on pollNow without moving the next boundary", async () => {
    const schedule = start();
    await vi.advanceTimersByTimeAsync(3 * ONE_MINUTE_MS);

    schedule.pollNow();
    expect(wave).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(INTERVAL_MS - 3 * ONE_MINUTE_MS - 1);
    expect(wave).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(wave).toHaveBeenCalledTimes(2);
  });

  it("holds no timer while hidden and runs no wave across missed boundaries", async () => {
    start();
    expect(vi.getTimerCount()).toBe(1);

    __setBrowserDocumentHiddenForTests(true);
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(3 * INTERVAL_MS);
    expect(wave).not.toHaveBeenCalled();
  });

  it("runs one wave on show and keeps the next boundary on the phase fixed at start", async () => {
    start();
    await vi.advanceTimersByTimeAsync(10 * ONE_MINUTE_MS);
    __setBrowserDocumentHiddenForTests(true);
    // The boundary at 15 minutes passes while hidden.
    await vi.advanceTimersByTimeAsync(10 * ONE_MINUTE_MS);
    expect(wave).not.toHaveBeenCalled();

    __setBrowserDocumentHiddenForTests(false);
    expect(wave).toHaveBeenCalledTimes(1);

    // Shown at minute 20; the next boundary is minute 30, not minute 35.
    await vi.advanceTimersByTimeAsync(10 * ONE_MINUTE_MS - 1);
    expect(wave).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(wave).toHaveBeenCalledTimes(2);
  });

  it("folds every ask made while a wave runs into one more wave after it ends", async () => {
    holdWaves();
    const schedule = start();

    schedule.pollNow();
    expect(wave).toHaveBeenCalledTimes(1);

    schedule.pollNow();
    schedule.pollNow();
    __setBrowserDocumentHiddenForTests(true);
    __setBrowserDocumentHiddenForTests(false);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(wave).toHaveBeenCalledTimes(1);

    held[0]?.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(wave).toHaveBeenCalledTimes(2);

    held[1]?.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(wave).toHaveBeenCalledTimes(2);
  });

  it("still runs the folded wave when the running one fails", async () => {
    holdWaves();
    const schedule = start();
    schedule.pollNow();
    schedule.pollNow();

    held[0]?.reject();
    await vi.advanceTimersByTimeAsync(0);

    expect(wave).toHaveBeenCalledTimes(2);
  });

  it("stops everything on dispose, including a wave folded behind a running one", async () => {
    holdWaves();
    const schedule = start();
    schedule.pollNow();
    schedule.pollNow();

    schedule.dispose();
    expect(vi.getTimerCount()).toBe(0);
    held[0]?.resolve();
    schedule.pollNow();
    __setBrowserDocumentHiddenForTests(true);
    __setBrowserDocumentHiddenForTests(false);
    await vi.advanceTimersByTimeAsync(3 * INTERVAL_MS);

    expect(wave).toHaveBeenCalledTimes(1);
  });
});
