import {
  HOST_UPDATE_ATTEMPT_PHASES,
  isTerminalPhase,
  type HostUpdateAttemptPhase,
} from "@traycer/protocol/config/host-update-attempt";
import type { LocalAttemptFacts } from "@traycer-clients/shared/platform/runner-host";
import type { FleetUpdateRecordObservation } from "@/lib/host/fleet-update/fleet-update-view";

/**
 * Turn Desktop's published durable-record FACTS into the projector's
 * record-derived arm.
 *
 * Desktop broadcasts facts from update-attempt.json so an offline host's last
 * recorded phase and failure can still be shown.
 *
 * ## FACTS ONLY
 *
 * The publisher probes the sibling lock holder separately for liveness
 * and its timestamp. Never infer liveness from the disk phase, or invent
 * execution, trigger, busy counts or errors that the host did not report.
 *
 * ## `null` is the fail-closed answer, and it has three causes
 *
 * Absent facts, an unrecognised phase, and a terminal phase that is NOT
 * `failed` all return `null`, which projects the ordinary `unknown`.
 *
 * ## Why `failed` is the exception
 *
 * A failed activation after macOS bootout can leave no host to report it.
 * Keep the failure as `lastKnownKind` under `unknown` to show it as last
 * seen. Skip completed and superseded records. A live superseded attempt
 * can still yield to a pending restart or staged update.
 *
 * The memorial is BOUNDED, which is what makes it honest. A terminal record
 * past `TERMINAL_ATTEMPT_RETENTION_MS` (seven days) is pruned at attempt-store
 * open — and, because a stable host may not open the store for months, the
 * read seams enforce the same bound without waiting for a contender: Desktop's
 * `readLocalAttemptFacts` answers `null` for an expired record, and the host's
 * `projectUpdateOperation` projects it as `none`.
 */
export function recordObservationFromLocalAttempt(input: {
  readonly hostId: string;
  readonly localAttempt: LocalAttemptFacts | null;
  readonly observedAtMs: number;
}): FleetUpdateRecordObservation | null {
  const facts = input.localAttempt;
  if (facts === null) return null;
  const phase = narrowPhase(facts.phase);
  // A newer host can write a phase this build cannot safely interpret.
  if (phase === null) return null;
  if (isTerminalPhase(phase) && phase !== "failed") return null;
  return {
    hostId: input.hostId,
    source: "durable-record",
    observedAtMs: input.observedAtMs,
    attemptId: facts.attemptId,
    targetVersion: facts.targetVersion,
    phase,
    // Forwarded verbatim, including `livenessObservedAtMs: null`. The stamp is
    // the publisher's clock at ITS probe, not this reader's clock at this
    // call: re-stamping here would restart the proof's life on every render
    // and make the deadline the projector applies unenforceable.
    liveness: facts.liveness,
    livenessObservedAtMs: facts.livenessObservedAtMs,
    // The cause a `failed` record carries. The record is the ONLY place it
    // exists when the host is down, which is the window this observation is
    // for; `null` on every other phase.
    errorMessage: facts.error?.message ?? null,
    errorCode: facts.error?.code ?? null,
    // The three ordering facts `preferLiveOverRecord` needs. They travel with
    // the observation rather than being read at the comparison site so the
    // projector stays pure and the adapter stays the only thing that knows
    // what an IPC payload looks like.
    updatedAt: facts.updatedAt,
    generation: facts.generation,
    sequence: facts.sequence,
  };
}

/**
 * `LocalAttemptFacts.phase` is now DECLARED as the protocol union, but the
 * value still crosses an IPC boundary as runtime data read off disk — the
 * type describes what a well-behaved producer sends, not what arrives. The
 * narrowing stays as the runtime enforcement of that declaration: refusing
 * beats guessing, and a phase this build does not know is not evidence it
 * can render.
 */
function narrowPhase(value: string): HostUpdateAttemptPhase | null {
  return HOST_UPDATE_ATTEMPT_PHASES.find((phase) => phase === value) ?? null;
}
