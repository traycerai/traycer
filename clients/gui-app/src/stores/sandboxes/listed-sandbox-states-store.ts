import { create } from "zustand";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { TaskHostRow } from "@traycer/protocol/host/task-host-summary";
import { clearOnAccountChange } from "@/stores/auth/clear-on-account-change";

type SandboxState = SandboxSummary["state"];

interface ListedSandboxStates {
  /**
   * What the sandbox list last said of each sandbox, by its host id. `null`
   * until the list has been read, and while it cannot be.
   */
  readonly byHostId: Readonly<Partial<Record<string, SandboxState>>> | null;
}

/** For routing that runs outside a component, where no query can be read. */
export const useListedSandboxStatesStore = create<ListedSandboxStates>(() => ({
  byHostId: null,
}));

/** Takes in a whole answer of the list. */
export function recordListedSandboxStates(
  rows: readonly SandboxSummary[],
): void {
  recordConfirmedSandboxEnds(
    rows.filter((row) => row.state === "destroyed").map((row) => row.hostId),
  );
  useListedSandboxStatesStore.setState({
    byHostId: Object.fromEntries(rows.map((row) => [row.hostId, row.state])),
  });
}

/** Takes in the one row a lifecycle request answered with. */
export function recordListedSandboxState(row: SandboxSummary): void {
  if (row.state === "destroyed") recordConfirmedSandboxEnds([row.hostId]);
  const { byHostId } = useListedSandboxStatesStore.getState();
  if (byHostId === null) return;
  useListedSandboxStatesStore.setState({
    byHostId: { ...byHostId, [row.hostId]: row.state },
  });
}

/** The list cannot be read: what it said before counts no more. */
export function forgetListedSandboxStates(): void {
  useListedSandboxStatesStore.setState({ byHostId: null });
}

clearOnAccountChange(forgetListedSandboxStates);

interface EndedSandboxes {
  readonly hostIds: ReadonlySet<string>;
}

/**
 * Sandboxes confirmed destroyed by the task hosts or sandbox service. The end is
 * permanent, and the sandbox list drops them.
 */
export const useEndedSandboxesStore = create<EndedSandboxes>(() => ({
  hostIds: new Set(),
}));

/** Takes in the ends a task's hosts answer with. */
export function recordEndedSandboxes(
  hosts: readonly Pick<TaskHostRow, "hostId" | "sandboxEnd">[],
): void {
  recordConfirmedSandboxEnds(
    hosts.filter((host) => host.sandboxEnd !== null).map((host) => host.hostId),
  );
}

export function recordConfirmedSandboxEnds(ended: readonly string[]): void {
  const { hostIds } = useEndedSandboxesStore.getState();
  if (ended.every((hostId) => hostIds.has(hostId))) return;
  useEndedSandboxesStore.setState({
    hostIds: new Set([...hostIds, ...ended]),
  });
}

export function forgetEndedSandboxes(): void {
  useEndedSandboxesStore.setState({ hostIds: new Set() });
}

clearOnAccountChange(forgetEndedSandboxes);

// A local Destroy press records who and when before the service answers.
// Neither that attribution nor a revoked connection establishes an end.
export function useConfirmedSandboxEnd(hostId: string | null): boolean {
  return useEndedSandboxesStore(
    (state) => hostId !== null && state.hostIds.has(hostId),
  );
}
