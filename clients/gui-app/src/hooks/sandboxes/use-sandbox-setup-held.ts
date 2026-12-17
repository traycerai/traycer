import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { create } from "zustand";

let sequence = 0;
export const nextListRead = () => ++sequence;
export const sandboxListReadBoundary = () => sequence;

// A null proof marks an outage. A negative boundary records a failure before any outage.
type Guard = { since: number; proof: WeakSet<object> | null; failed?: string };
export const useSetupAfter = create(() => new Map<string, Guard>());

/** Only the current list can retire outages. A missing report cannot clear a failure. */
export function recordSetupRead(rows: readonly SandboxSummary[], seq: number) {
  const next = new Map(useSetupAfter.getState());
  for (const [host, guard] of next) {
    const listed = rows.some((r) => r.hostId === host || r.id === guard.failed);
    if (!listed && seq > guard.since) next.delete(host);
  }
  for (const row of rows) {
    const { hostId, id, guestConfigured } = row;
    const old = next.get(hostId);
    if (!old && guestConfigured !== false) continue;
    const guard: Guard = old ?? { since: -1, proof: new WeakSet() };
    if (guestConfigured === false) next.set(hostId, { ...guard, failed: id });
    if (seq <= guard.since || !guard.proof) continue;
    if (guestConfigured === null && guard.failed === id) continue;
    if (guestConfigured === true && guard.failed === id)
      next.set(hostId, { since: guard.since, proof: guard.proof });
    guard.proof.add(row);
  }
  useSetupAfter.setState(next, true);
}

export const setupFor = (host: string) => useSetupAfter.getState().get(host);
export const needsSetup = (row: SandboxSummary) =>
  row.state === "awake" && !row.frozen;

export function useSandboxSetupHeld(
  row: SandboxSummary | null | undefined,
  list: { isError: boolean; data?: object | null } | null,
  stage: StagedSandbox | null,
): "held" | "recovered" | null {
  const guard = useSetupAfter((state) =>
    state.get(stage?.createdHostId ?? row?.hostId ?? ""),
  );
  if (!guard) return null;
  const held = list?.isError || !row || !guard.proof?.has(row);
  if (!stage) return held ? "held" : null;
  if (stage.failure?.kind !== "settings" || guard.proof?.has(stage.failure))
    return null;
  if (held || row.hostId !== stage.createdHostId) return "held";
  return recovery(row, guard);
}

function recovery(row: SandboxSummary, guard: Guard) {
  if (!needsSetup(row) || row.guestConfigured === null) return "held";
  return row.guestConfigured && guard.since >= 0 ? "recovered" : null;
}
