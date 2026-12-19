import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { create } from "zustand";

let sequence = 0;
export const nextListRead = () => ++sequence;
export const sandboxListReadBoundary = () => sequence;

// A null proof marks an outage. A negative boundary precedes any outage.
type Guard = {
  since: number;
  proof: WeakSet<object> | null;
  report?: SandboxSummary;
  stamp?: number;
};
export const useSetupAfter = create(() => new Map<string, Guard>());

/** Only the latest admitted list can supply a guest report for this wake. */
export function recordSetupRead(rows: readonly SandboxSummary[], seq: number) {
  const next = new Map(useSetupAfter.getState());
  for (const [host, guard] of next) {
    const listed = rows.some((r) => r.hostId === host);
    if (!listed && seq > guard.since) next.delete(host);
  }
  for (const row of rows) {
    const { hostId, guestConfigured } = row;
    const old = next.get(hostId);
    const guard: Guard = old ?? { since: -1, proof: new WeakSet() };
    if (seq <= guard.since || !guard.proof) continue;
    const ready = needsSetup(row) && guestConfigured && row.phase === "ready";
    if (ready && admitted(row)) continue;
    const report = ready || guestConfigured === false ? row : undefined;
    next.set(hostId, { ...guard, report, stamp: ready ? seq : undefined });
  }
  useSetupAfter.setState(next, true);
}

export const setupFor = (host: string) => useSetupAfter.getState().get(host);
export const needsSetup = (row: SandboxSummary) =>
  row.state === "awake" && !row.frozen;

const key = (r: SandboxSummary | undefined) =>
  r && JSON.stringify([r.id, r.lastTransitionAt, r.guestConfigured, r.phase]);
export const admitted = (r: SandboxSummary) =>
  key(setupFor(r.hostId)?.report) === key(r);

export function useSandboxSetupHeld(
  row: SandboxSummary | null | undefined,
  list: { isError: boolean; data?: object | null } | null,
  stage: StagedSandbox | null,
): "held" | "recovered" | null {
  const guard = useSetupAfter((state) =>
    state.get(stage?.createdHostId ?? row?.hostId ?? ""),
  );
  if (!guard) return null;
  const held = list?.isError || !row || !admitted(row);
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
