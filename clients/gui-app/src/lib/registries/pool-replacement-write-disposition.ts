import type { PoolReplacementWriteDisposition } from "@/stores/epics/open-epic/session-registry";
import type { PoolReplacementWriteSettlements } from "@/stores/epics/open-epic/store";
import type { EpicWriteAdoptionCandidate } from "@/stores/epics/open-epic/runtime/epic-write-adoption-prefix";
import type { EpicWriteAdoptionProof } from "@/stores/epics/open-epic/runtime/epic-write-adoption-baseline";
import {
  ExpiredEpicWriteOutcomeError,
  PoolReplacementAbandonedWriteError,
} from "@/lib/local-epic-write-outcome";
import { toastIndeterminateHostWrite } from "@/lib/host/host-write-notice";
import type { WriteCommandOutcome } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type {
  AdoptedCommand,
  CommandRecord,
  CommandResolution,
} from "@traycer-clients/shared/replica-runtime";
import {
  carriedLaneAdmission,
  isLaneWriteIntent,
  laneWriteTarget,
  laneWriteTouches,
  sameLaneIdentity,
  type EpicWriteCommandIntent,
} from "@/stores/epics/open-epic/runtime/epic-write-command";

/** A write whose answer was lost: the outcome stays unknown. */
function unknownOutcome(): Promise<never> {
  toastIndeterminateHostWrite();
  return Promise.reject(new ExpiredEpicWriteOutcomeError());
}

/**
 * The outcome of a write the replaced session sent, from its send's own
 * answer. The send resends its key until the host answers or its transport
 * episode ends, so the write is reported lost only when that episode ended
 * with no answer, and it is never sent again here.
 */
function settledBySend(
  command: AdoptedCommand<EpicWriteCommandIntent>,
  outcome: WriteCommandOutcome,
): Promise<CommandRecord<EpicWriteCommandIntent>> {
  const settled = (
    resolution: CommandResolution,
  ): Promise<CommandRecord<EpicWriteCommandIntent>> =>
    Promise.resolve({
      ...command,
      state: resolution.kind,
      delivery: "settled",
      resolution,
    });
  if (outcome.ok) {
    return settled({
      kind: "committed",
      hostId: outcome.hostId,
      entityVersion: null,
    });
  }
  const { failure } = outcome;
  if (failure.kind === "rejected") return settled(failure.resolution);
  if (failure.kind === "queued")
    return Promise.reject(new PoolReplacementAbandonedWriteError());
  return unknownOutcome();
}

/** An earlier write that does not follow, and whether it may still run. */
interface LeftWrite {
  readonly intent: EpicWriteCommandIntent;
  readonly mayStillRun: boolean;
}

/**
 * Whether a lane write with complete enqueue evidence can follow: no earlier
 * write that does not follow touches it (`laneWriteTouches`). Such a request
 * may still be in flight from the replaced session and land after the
 * replacement's own check, so the later write cannot rely on that check.
 */
function laneWriteFollows(
  intent: EpicWriteCommandIntent,
  left: readonly LeftWrite[],
): boolean {
  const lane = carriedLaneAdmission(intent);
  return (
    lane !== null &&
    isLaneWriteIntent(intent) &&
    !left.some((earlier) =>
      laneWriteTouches(earlier.intent, intent, lane, earlier.mayStillRun),
    )
  );
}

/**
 * A carried write's proof, with the values that earlier lane writes of the
 * same field, on the same artifact, committed after the fence took the
 * evidence, which therefore does not hold them.
 */
function proofWithCommitted(
  proof: EpicWriteAdoptionProof,
  intent: EpicWriteCommandIntent,
  committed: readonly EpicWriteCommandIntent[],
): EpicWriteAdoptionProof {
  return proof.kind === "lane"
    ? {
        kind: "lane",
        confirmedTargets: [
          ...proof.confirmedTargets,
          ...committedSinceFence(intent, committed),
        ],
      }
    : proof;
}

function committedSinceFence(
  intent: EpicWriteCommandIntent,
  committed: readonly EpicWriteCommandIntent[],
): (string | number | null)[] {
  const identity = carriedLaneAdmission(intent)?.identity ?? null;
  if (identity === null) return [];
  return committed.flatMap((earlier) => {
    const earlierIdentity = carriedLaneAdmission(earlier)?.identity ?? null;
    return isLaneWriteIntent(earlier) &&
      earlier.kind === intent.kind &&
      earlier.artifactId === intent.artifactId &&
      earlierIdentity !== null &&
      sameLaneIdentity(earlierIdentity, identity)
      ? [laneWriteTarget(earlier)]
      : [];
  });
}

export const adoptPoolReplacementWrites: PoolReplacementWriteDisposition = ({
  outgoing,
  successor,
  ownsSuccessor,
  writes,
}) => {
  const previous = outgoing.store.getState();
  const reparentFailures = [...previous.poolReplacementReparentFailures];
  for (const { commandId, state, intent } of previous.writeCommands) {
    if (state === "abandoned" && intent.kind === "reparent-artifact") {
      reparentFailures.push({ state, commandId, intent });
    }
  }

  const prefix: EpicWriteAdoptionCandidate[] = [];
  const acceptedPredecessors = new Set<string>();
  /** The writes so far that do not follow, in queue order. */
  const left: LeftWrite[] = [];
  /** The writes the fence listed that have committed since. */
  const committed: EpicWriteCommandIntent[] = [];
  const settlements = new Map<
    string,
    Promise<CommandRecord<EpicWriteCommandIntent>>
  >();
  for (const { command, dispatch, baseline, ended } of writes) {
    const { commandId, intent } = command;
    if (ended !== null) {
      // Its waiter stays with the replaced session. Only a refusal shows a
      // request never ran.
      if (ended === "committed") committed.push(intent);
      else left.push({ intent, mayStillRun: ended !== "rejected" });
      continue;
    }
    if (dispatch === "sent-or-possibly-sent") {
      left.push({ intent, mayStillRun: true });
      const send = previous.writeCommandSend(commandId);
      settlements.set(
        commandId,
        send === null
          ? unknownOutcome()
          : send.then((outcome) => settledBySend(command, outcome)),
      );
    } else if (
      baseline !== null &&
      (baseline.kind === "lane"
        ? laneWriteFollows(intent, left)
        : baseline.kind !== "dependent" ||
          baseline.predecessorIds.every((id) => acceptedPredecessors.has(id)))
    ) {
      prefix.push({
        command,
        baseline: proofWithCommitted(baseline, intent, committed),
      });
      acceptedPredecessors.add(commandId);
    } else {
      left.push({ intent, mayStillRun: false });
      if (intent.kind === "reparent-artifact") {
        reparentFailures.push({ state: "abandoned", commandId, intent });
      }
      settlements.set(
        commandId,
        Promise.reject(new PoolReplacementAbandonedWriteError()),
      );
    }
  }

  // Preparing posts the prefix before any subscriber can submit a new write.
  const adopted: PoolReplacementWriteSettlements =
    prefix.length === 0
      ? new Map()
      : successor.store
          .getState()
          .preparePoolReplacementWrites(prefix, ownsSuccessor);
  if (reparentFailures.length > 0) {
    successor.store.setState({
      poolReplacementReparentFailures: reparentFailures,
    });
  }
  return new Map([...settlements, ...adopted]);
};
