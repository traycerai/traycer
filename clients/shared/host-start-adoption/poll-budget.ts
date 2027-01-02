// A slow RPC or file read still spends the budget while the event loop runs.
// Treat five missed heartbeats as a suspension. Count up to one
// monotonic tick per stall without resetting the remaining time. This clock never
// changes the validity window of a published grant.
const TICK_MS = 1_000;

export interface PollBudget {
  remainingMs(): number;
  readonly pauses: number;
  readonly pausedMs: number;
}

export async function withPollBudget<T>(
  durationMs: number,
  run: (budget: PollBudget) => Promise<T>,
): Promise<T> {
  let wall = Date.now();
  let monotonic = performance.now();
  let deadline = monotonic + durationMs;
  let pauses = 0;
  let pausedMs = 0;
  const remainingMs = (): number => {
    const now = Date.now();
    const tick = performance.now();
    // A wall-clock step (or rounding at every poll) must never spend
    // time. Some platforms stop their monotonic clock during sleep, so
    // use the wall clock to detect those pauses too.
    const elapsed = tick - monotonic;
    const gap = Math.max(now - wall, elapsed);
    wall = now;
    monotonic = tick;
    if (gap >= 6 * TICK_MS) {
      pauses++;
      const counted = Math.min(elapsed, TICK_MS);
      pausedMs += Math.round(gap - counted);
      deadline += elapsed - counted;
    }
    return Math.max(0, deadline - tick);
  };
  const timer = setInterval(remainingMs, TICK_MS);
  try {
    return await run({
      remainingMs,
      get pauses() {
        return pauses;
      },
      get pausedMs() {
        return pausedMs;
      },
    });
  } finally {
    clearInterval(timer);
  }
}
