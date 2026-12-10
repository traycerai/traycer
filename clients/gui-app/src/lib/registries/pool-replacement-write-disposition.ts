import type { PoolReplacementWriteDisposition } from "@/stores/epics/open-epic/session-registry";
import type { PoolReplacementWriteSettlements } from "@/stores/epics/open-epic/store";
import type { EpicWriteAdoptionCandidate } from "@/stores/epics/open-epic/runtime/epic-write-adoption-prefix";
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
import type { EpicWriteCommandIntent } from "@/stores/epics/open-epic/runtime/epic-write-command";
import { writeCommandSendInFlight } from "@/lib/registries/write-command-sends";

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
  const settlements = new Map<
    string,
    Promise<CommandRecord<EpicWriteCommandIntent>>
  >();
  for (const { command, dispatch, baseline } of writes) {
    const { commandId, intent } = command;
    if (dispatch === "sent-or-possibly-sent") {
      const send = writeCommandSendInFlight(commandId);
      settlements.set(
        commandId,
        send === null
          ? unknownOutcome()
          : send.then((outcome) => settledBySend(command, outcome)),
      );
    } else if (
      baseline !== null &&
      (baseline.kind !== "dependent" ||
        baseline.predecessorIds.every((id) => acceptedPredecessors.has(id)))
    ) {
      prefix.push({ command, baseline });
      acceptedPredecessors.add(commandId);
    } else {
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
