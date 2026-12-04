import type { PoolReplacementWriteDisposition } from "@/stores/epics/open-epic/session-registry";
import type { PoolReplacementWriteSettlements } from "@/stores/epics/open-epic/store";
import type { EpicWriteAdoptionCandidate } from "@/stores/epics/open-epic/runtime/epic-write-adoption-prefix";
import {
  ExpiredEpicWriteOutcomeError,
  PoolReplacementAbandonedWriteError,
} from "@/lib/local-epic-write-outcome";
import { toastIndeterminateHostWrite } from "@/lib/host/host-write-notice";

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
  const settlements = new Map<string, Promise<never>>();
  for (const { command, dispatch, baseline } of writes) {
    const { commandId, intent } = command;
    if (dispatch === "sent-or-possibly-sent") {
      toastIndeterminateHostWrite();
      settlements.set(
        commandId,
        Promise.reject(new ExpiredEpicWriteOutcomeError()),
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
