import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";
import type { UseQueryResult } from "@tanstack/react-query";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { create } from "zustand";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostUnavailability,
  isRemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { hasReadyRemoteSession } from "@traycer-clients/shared/host-transport/remote/index";

export const listReadStarts = new WeakMap<
  SandboxListResponse,
  { readonly sentAt: number; readonly sequence: number }
>();
let sequence = 0;
export const beginSandboxListRead = () => ++sequence;
export const sandboxListReadBoundary = () => sequence;

// The window's return watch outlives every consumer of the same list.
type Boundary = {
  readonly sequence: number;
  readonly confirmed: WeakSet<object>;
};
export const useSetupAfter = create<ReadonlyMap<string, Boundary>>(
  () => new Map(),
);

const OFFLINE: Boundary = { sequence: Infinity, confirmed: new WeakSet() };

/** Only current sandbox hosts survive a directory update. A session overrides stale registry or lease evidence. */
export function observeSandboxSetup(
  entries: readonly HostDirectoryEntry[],
  dead: ReadonlySet<string>,
): void {
  const current = useSetupAfter.getState();
  const next = new Map<string, Boundary>();
  for (const entry of entries) {
    if (!isRemoteHostDirectoryEntry(entry) || !entry.sandbox) continue;
    const { hostId } = entry;
    const old = current.get(hostId);
    if (
      !hasReadyRemoteSession(hostId) &&
      (dead.has(hostId) ||
        hostUnavailability(entry) === "offline" ||
        (old === OFFLINE && entry.transportDialability !== "dialable"))
    )
      next.set(hostId, OFFLINE);
    else if (old === OFFLINE)
      next.set(hostId, { sequence, confirmed: new WeakSet() });
    else if (old) next.set(hostId, old);
  }
  useSetupAfter.setState(next, true);
}

export function needsSetup(row: SandboxSummary | null) {
  return row?.state === "awake" && !row.frozen;
}

export function setupReadHeld(
  after: Boundary | undefined,
  data: SandboxListResponse | null | undefined,
  row: SandboxSummary | null | undefined,
) {
  if (row && !data?.sandboxes.includes(row)) return true;
  return (
    after !== undefined &&
    (!data || (listReadStarts.get(data)?.sequence ?? 0) <= after.sequence)
  );
}

/** Only a successful read started after reconnect can confirm setup. */
export function useSandboxSetupHeld(
  row: SandboxSummary | null | undefined,
  list: Pick<UseQueryResult<SandboxListResponse | null>, "data" | "isError">,
  stage: StagedSandbox | null,
): "held" | "recovered" | null {
  const after = useSetupAfter((state) =>
    state.get(stage?.createdHostId ?? row?.hostId ?? ""),
  );
  if (!after) return null;
  const held = list.isError || setupReadHeld(after, list.data, row);
  if (stage === null) return held ? "held" : null;
  if (stage.failure?.kind !== "settings" || after.confirmed.has(stage.failure))
    return null;
  if (held || !row || row.hostId !== stage.createdHostId || !needsSetup(row))
    return "held";
  return row.guestConfigured === false ? null : "recovered";
}
