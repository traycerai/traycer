import type {
  PoolReplacementWrite,
  PoolReplacementWriteDisposition,
} from "@/stores/epics/open-epic/session-registry";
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
  setsSameLaneField,
  withConfirmed,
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
  // One waiting to go again never ran, unless an earlier send may have.
  if (failure.kind === "queued" && outcome.mayHaveRun !== true)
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
 * A carried write's proof, with what earlier lane writes of the same field,
 * on the same artifact, that committed after the fence took the evidence
 * confirm: the value each set, and the values each was itself confirmed on.
 * The evidence does not hold them.
 */
function proofWithCommitted(
  proof: EpicWriteAdoptionProof,
  intent: EpicWriteCommandIntent,
  committed: readonly PoolReplacementWrite[],
): EpicWriteAdoptionProof {
  return proof.kind === "lane"
    ? {
        kind: "lane",
        confirmedTargets: withConfirmed(
          proof.confirmedTargets,
          committedSinceFence(intent, committed),
        ),
      }
    : proof;
}

function committedSinceFence(
  intent: EpicWriteCommandIntent,
  committed: readonly PoolReplacementWrite[],
): (string | number | null)[] {
  return committed.flatMap(({ command, confirmed }) =>
    setsSameLaneField(command.intent, intent)
      ? [...confirmed, laneWriteTarget(command.intent)]
      : [],
  );
}

/**
 * Notes a write the fence listed that ended before the swap, whose waiter
 * stays with the replaced session: a commit's value for the writes behind
 * it, any other end as a write that does not follow. Nothing goes out after
 * the fence, so one not sent then never ran, and of one sent, only a
 * refusal shows it never ran.
 */
function noteEndedBeforeSwap(
  write: PoolReplacementWrite,
  committed: PoolReplacementWrite[],
  left: LeftWrite[],
): void {
  const { command, dispatch, ended } = write;
  if (ended === "committed") {
    committed.push(write);
    return;
  }
  left.push({
    intent: command.intent,
    mayStillRun: dispatch === "sent-or-possibly-sent" && ended !== "rejected",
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
  const committed: PoolReplacementWrite[] = [];
  const settlements = new Map<
    string,
    Promise<CommandRecord<EpicWriteCommandIntent>>
  >();
  for (const write of writes) {
    const { command, dispatch, baseline } = write;
    const { commandId, intent } = command;
    if (write.ended !== null) {
      noteEndedBeforeSwap(write, committed, left);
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
