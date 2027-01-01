import { WINDOWS_HOST_REOPEN_REQUIRED } from "@traycer-clients/shared/platform/runner-host";
import type { ConvergeReadyOk, MutationOutcome } from "./host-controller-types";
import type { RunningHostIdentity } from "./host-state";
import type { LocalHostIdentity } from "./local-host-identity";
import {
  getPublishedProcessIdentityVerdict,
  probeProcessExistenceWithoutSpawn,
} from "./process-identity";

type EnsureOutcome = MutationOutcome<ConvergeReadyOk>;

const WAITS_MS = [30_000, 60_000, 300_000, 900_000] as const;

interface RetryIdentity {
  readonly kind: LocalHostIdentity["kind"];
  readonly enrollment: string | null;
  readonly process: string | null;
  readonly verified: boolean;
}

async function retryIdentity(
  local: LocalHostIdentity,
  host: RunningHostIdentity | null,
): Promise<RetryIdentity> {
  const enrollment = local.kind === "named" ? local.hostId : null;
  const absent = {
    enrollment,
    kind: local.kind,
    process: null,
    verified: false,
  };
  if (host === null || probeProcessExistenceWithoutSpawn(host.pid) === "gone")
    return absent;
  const verdict = await getPublishedProcessIdentityVerdict(
    host.pid,
    host.processStartIdentity,
  );
  if (verdict === "mismatch" || verdict === "dead") return absent;
  return {
    enrollment,
    kind: local.kind,
    process: `${verdict}:${host.pid}:${host.processStartIdentity ?? host.startedAt}`,
    verified: local.kind === "named" && verdict === "current",
  };
}

/** Startup and selection share the same serialized ensure lane and deadline.
 * Only attempts advance the delay. A held poll leaves the recorded failure
 * alone and supplies no new lease evidence.
 */
export class WindowsHandoffRetry {
  private generation = 0;
  private wait: {
    readonly identity: RetryIdentity;
    readonly until: number;
    readonly next: number;
    readonly message: string;
  } | null = null;

  constructor(
    private readonly readLocalIdentity: () => Promise<LocalHostIdentity>,
  ) {}

  reset(): void {
    this.generation++;
    this.wait = null;
  }

  async run(
    host: RunningHostIdentity | null,
    automatic: boolean,
    attempt: () => Promise<EnsureOutcome>,
  ): Promise<EnsureOutcome> {
    // Keep the extra disk and process probes off the ordinary ensure path.
    const previous = automatic ? this.wait : null;
    const identity =
      previous === null
        ? null
        : await retryIdentity(await this.readLocalIdentity(), host);
    const same =
      previous !== null &&
      previous === this.wait &&
      identity !== null &&
      previous.identity.kind === identity.kind &&
      previous.identity.enrollment === identity.enrollment &&
      previous.identity.process === identity.process;
    if (same && performance.now() < previous.until)
      return { kind: "deferred", message: previous.message };

    this.wait = null;
    const generation = this.generation;
    const result = await attempt();
    if (
      result.kind === "failed" &&
      result.errorCode === WINDOWS_HOST_REOPEN_REQUIRED.code
    ) {
      const observed =
        identity ?? (await retryIdentity(await this.readLocalIdentity(), host));
      // A confirmed withdrawal can race the CLI or the identity read. The
      // obsolete refusal must neither re-arm the wait nor count as a failure.
      if (generation !== this.generation)
        return { kind: "deferred", message: result.message };
      const index = same ? previous.next : 0;
      this.wait = {
        identity: observed,
        until: performance.now() + WAITS_MS[index],
        // Repeated unknowns do not establish that the same host is still here.
        next: Math.min(index + 1, observed.verified ? WAITS_MS.length - 1 : 1),
        message: result.message,
      };
    }
    return result;
  }
}
