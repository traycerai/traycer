import { AsyncLocalStorage } from "node:async_hooks";
import type { ProgressInfo } from "./output";

/**
 * Desktop resets its ten-minute lifecycle idle timeout for each recognized
 * NDJSON event. Bounded waits can together exceed that limit, so report
 * when each begins.
 * Never send periodic heartbeats here, as they would hide a stuck command.
 * runCommand scopes reporting to the command body so library calls outside
 * it stay silent.
 */
const boundedWaitReporter = new AsyncLocalStorage<
  (info: ProgressInfo) => void
>();

/**
 * One stage for every such wait. The renderer's stall detection keys on the
 * stage, never the message (`laneProgressAdvanceKey`), so a run of waits reads
 * to it as one step: these lines keep the CLI alive, and they do not hold off
 * the Retry surface a slow step earns. The message says which wait began.
 */
export const BOUNDED_WAIT_PROGRESS_STAGE = "lifecycle-wait";

export function withBoundedWaitProgress<T>(
  report: (info: ProgressInfo) => void,
  run: () => Promise<T>,
): Promise<T> {
  return boundedWaitReporter.run(report, run);
}

/**
 * Report that a bounded wait is about to begin. `message` is shown to a
 * person - Desktop's lane detail line, a terminal's progress line - so it is
 * plain prose and names no account, host or process.
 */
export function reportBoundedWait(message: string): void {
  const report = boundedWaitReporter.getStore();
  if (report === undefined) return;
  try {
    report({
      stage: BOUNDED_WAIT_PROGRESS_STAGE,
      message,
      percent: null,
      bytes: null,
      totalBytes: null,
      workUnits: null,
    });
  } catch {
    // A progress line never changes what the lifecycle step does: the wait
    // that follows runs whether or not its announcement was written.
  }
}
