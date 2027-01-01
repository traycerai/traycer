// A slow RPC or file read still spends the budget while the event loop runs.
// Treat five missed heartbeats as a suspension. Charge one tick even then,
// so repeated stalls cannot renew a lease indefinitely. This clock never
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
  let remaining = durationMs;
  let pauses = 0;
  let pausedMs = 0;
  const remainingMs = (): number => {
    const now = Date.now();
    const tick = performance.now();
    const gap = Math.max(now - wall, tick - monotonic);
    wall = now;
    monotonic = tick;
    if (gap >= 6 * TICK_MS) {
      pauses++;
      pausedMs += Math.round(gap - TICK_MS);
      remaining -= TICK_MS;
    } else {
      remaining -= gap;
    }
    return Math.max(0, remaining);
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
