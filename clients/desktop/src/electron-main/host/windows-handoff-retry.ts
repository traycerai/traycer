import { WINDOWS_HOST_REOPEN_REQUIRED } from "@traycer-clients/shared/platform/runner-host";
import type { ConvergeReadyOk, MutationOutcome } from "./host-controller-types";
import type { RunningHostIdentity } from "./host-state";
import { probeProcessExistenceWithoutSpawn } from "./process-identity";

type EnsureOutcome = MutationOutcome<ConvergeReadyOk>;
type Failure = Extract<EnsureOutcome, { kind: "failed" }>;

const WAITS_MS = [30_000, 60_000, 300_000, 900_000] as const;

function processKey(host: RunningHostIdentity | null): string | null {
  // pid.json can outlive the host. Check for exit without starting a helper.
  if (host === null || probeProcessExistenceWithoutSpawn(host.pid) === "gone")
    return null;
  return `${host.pid}:${host.processStartIdentity ?? host.startedAt}`;
}

/** Startup and selection share the same serialized ensure lane and deadline.
 * Only actual attempts advance the delay. Polls see the original failure.
 */
export class WindowsHandoffRetry {
  private wait: {
    readonly process: string | null;
    readonly until: number;
    readonly next: number;
    readonly failure: Failure;
  } | null = null;

  reset(): void {
    this.wait = null;
  }

  async run(
    host: RunningHostIdentity | null,
    automatic: boolean,
    attempt: () => Promise<EnsureOutcome>,
  ): Promise<EnsureOutcome> {
    const previous = this.wait;
    const key = previous === null ? undefined : processKey(host);
    const same = automatic && previous !== null && previous.process === key;
    if (same && performance.now() < previous.until) return previous.failure;

    this.reset();
    const result = await attempt();
    if (
      result.kind === "failed" &&
      result.errorCode === WINDOWS_HOST_REOPEN_REQUIRED.code
    ) {
      const index = same ? previous.next : 0;
      this.wait = {
        process: key === undefined ? processKey(host) : key,
        until: performance.now() + WAITS_MS[index],
        next: Math.min(index + 1, WAITS_MS.length - 1),
        failure: result,
      };
    }
    return result;
  }
}
