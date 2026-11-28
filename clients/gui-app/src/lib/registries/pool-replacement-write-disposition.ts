import type { PoolReplacementWriteDisposition } from "@/stores/epics/open-epic/session-registry";
import {
  ExpiredEpicWriteOutcomeError,
  PoolReplacementAbandonedWriteError,
} from "@/lib/local-epic-write-outcome";
import { toastIndeterminateHostWrite } from "@/lib/host/host-write-notice";

export const failPoolReplacementWrites: PoolReplacementWriteDisposition = ({
  outgoing,
  successor,
  writes,
}) => {
  const reparentFailures = [
    ...outgoing.store.getState().poolReplacementReparentFailures,
  ];
  const settlements = new Map<string, Promise<never>>();
  for (const { command, dispatch } of writes) {
    const { commandId, intent } = command;
    if (dispatch === "sent-or-possibly-sent") {
      // The old worker can no longer observe this attempt. Keep its outcome
      // neutral and do not offer another attempt on the successor.
      toastIndeterminateHostWrite();
      settlements.set(
        commandId,
        Promise.reject(new ExpiredEpicWriteOutcomeError()),
      );
      continue;
    }
    if (intent.kind === "reparent-artifact") {
      reparentFailures.push({ state: "abandoned", commandId, intent });
    }
    settlements.set(
      commandId,
      Promise.reject(new PoolReplacementAbandonedWriteError()),
    );
  }
  if (reparentFailures.length > 0) {
    successor.store.setState({
      poolReplacementReparentFailures: reparentFailures,
    });
  }
  return settlements;
};
