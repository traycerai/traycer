import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  admitted,
  needsSetup,
  useSetupAfter,
} from "@/hooks/sandboxes/use-sandbox-setup-held";

// A lifecycle answer updates one cached row and clears isError, but keeps
// the last list read's timestamp. It cannot confirm another row's setup.
export function sandboxSetupListFailed(list: {
  readonly isError: boolean;
  readonly errorUpdatedAt: number;
  readonly dataUpdatedAt: number;
}): boolean {
  return list.isError || list.errorUpdatedAt > list.dataUpdatedAt;
}

export function useSetupSummary(row: SandboxSummary, listFailed: boolean) {
  // A list read can replace the guard without changing the row's admission.
  const unconfirmed = useSetupAfter((state) => {
    const guard = state.get(row.hostId);
    if (!guard) return false;
    // Legacy guests may omit the phase or the whole report. After an outage
    // only a matching report from a new list read can lift the hold.
    if (
      guard.since < 0 &&
      guard.report === undefined &&
      needsSetup(row) &&
      row.guestConfigured !== false &&
      row.phase === null
    )
      return false;
    return !admitted(row);
  });
  const held = listFailed || unconfirmed;
  const summary = held ? { ...row, guestConfigured: null } : row;
  return { summary, setup: held ? null : row };
}
