import { WINDOWS_HOST_REOPEN_REQUIRED } from "@traycer-clients/shared/platform/runner-host";
import type { ConvergeReadyOk, MutationOutcome } from "./host-controller-types";
import type { RunningHostIdentity } from "./host-state";
import {
  getPublishedProcessIdentityVerdict,
  probeProcessExistenceWithoutSpawn,
} from "./process-identity";

type EnsureOutcome = MutationOutcome<ConvergeReadyOk>;

const WAITS_MS = [30_000, 60_000, 300_000, 900_000] as const;

async function processKey(
  host: RunningHostIdentity | null,
): Promise<string | null> {
  if (host === null || probeProcessExistenceWithoutSpawn(host.pid) === "gone")
    return null;
  // A stale pid.json can name an unrelated live process. Only a positive
  // mismatch or death proves the old incarnation has left.
  if (host.processStartIdentity === null)
    return `unknown:${host.pid}:${host.startedAt}`;
  const verdict = await getPublishedProcessIdentityVerdict(
    host.pid,
    host.processStartIdentity,
  );
  if (verdict === "mismatch" || verdict === "dead") return null;
  return `${verdict}:${host.pid}:${host.processStartIdentity}`;
}

/** Startup and selection share the same serialized ensure lane and deadline.
 * Only attempts advance the delay. A held poll leaves the recorded failure
 * alone and supplies no new lease evidence.
 */
export class WindowsHandoffRetry {
  private wait: {
    readonly hostId: string | null;
    readonly process: string | null;
    readonly until: number;
    readonly next: number;
    readonly message: string;
  } | null = null;

  constructor(private readonly readHostId: () => Promise<string | null>) {}

  reset(): void {
    this.wait = null;
  }

  async run(
    host: RunningHostIdentity | null,
    automatic: boolean,
    attempt: () => Promise<EnsureOutcome>,
  ): Promise<EnsureOutcome> {
    const previous = this.wait;
    const hostId = await this.readHostId();
    const key = previous === null ? undefined : await processKey(host);
    const same =
      automatic &&
      previous !== null &&
      previous === this.wait &&
      previous.hostId === hostId &&
      previous.process === key;
    if (same && performance.now() < previous.until)
      return { kind: "deferred", message: previous.message };

    this.reset();
    const result = await attempt();
    if (
      result.kind === "failed" &&
      result.errorCode === WINDOWS_HOST_REOPEN_REQUIRED.code
    ) {
      const index = same ? previous.next : 0;
      this.wait = {
        hostId,
        process: key === undefined ? await processKey(host) : key,
        until: performance.now() + WAITS_MS[index],
        next: Math.min(index + 1, WAITS_MS.length - 1),
        message: result.message,
      };
    }
    return result;
  }
}
