import { clearTimeout, setTimeout } from "node:timers";
import { inspect } from "node:util";
import { onTestFinished } from "vitest";
import {
  DEFAULT_TIMEOUT_MS,
  remainingTestWaitMs,
} from "../../../../../../scripts/test-poll-lasts-its-test";

// A missing signal must fail even when the test controls the renderer's clock.
const armDeadline = setTimeout;
const clearDeadline = clearTimeout;

type Subscribe = (listener: () => void) => () => void;

/** Observe a published change, including one that happened before subscribing. */
export function waitForGraphSignal<State>(
  step: string,
  subscribe: Subscribe,
  read: () => State,
  reached: (state: State) => boolean,
): Promise<void> {
  const ready = Promise.withResolvers<void>();
  let last: State | undefined;
  let finished = false;

  const finish = (error: Error | null): void => {
    if (finished) return;
    finished = true;
    if (error === null) ready.resolve();
    else ready.reject(error);
  };
  const check = (): void => {
    if (finished) return;
    try {
      last = read();
      if (reached(last)) finish(null);
    } catch (cause) {
      finish(
        new Error(
          `Signal check failed while waiting for ${step}. Last observed: ${inspect(last)}.`,
          { cause },
        ),
      );
    }
  };
  const stop = subscribe(check);
  const missing = (why: string) =>
    new Error(
      `${why} while waiting for ${step}. Last observed: ${inspect(last)}.`,
    );
  const remaining = remainingTestWaitMs() ?? DEFAULT_TIMEOUT_MS;
  const deadline = armDeadline(
    () => finish(missing("Deadline expired")),
    Math.max(0, remaining),
  );
  const settled = ready.promise.finally(() => {
    clearDeadline(deadline);
    stop();
  });
  // Teardown also awaits cleanup if an earlier assertion abandoned this wait.
  const cleaned = settled.catch(() => undefined);
  onTestFinished(() => {
    if (!finished) finish(missing("Test ended"));
    return cleaned;
  });
  check();
  return settled;
}

/** A test transport's calls, with a signal for each call as it is made. */
export class GraphTestCalls<Call> {
  readonly calls: Call[] = [];
  private readonly listeners = new Set<() => void>();

  record(call: Call): void {
    this.calls.push(call);
    for (const notify of this.listeners) notify();
  }

  whenCount(count: number, step: string): Promise<void> {
    return waitForGraphSignal(
      `${step} (expected ${String(count)} calls)`,
      (listen) => {
        this.listeners.add(listen);
        return () => this.listeners.delete(listen);
      },
      () => this.calls.length,
      (actual) => actual >= count,
    );
  }
}
