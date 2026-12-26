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
  useListedSandboxStatesStore.setState({
    byHostId: Object.fromEntries(rows.map((row) => [row.hostId, row.state])),
  });
}

/** Takes in the one row a lifecycle request answered with. */
export function recordListedSandboxState(row: SandboxSummary): void {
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
 * The sandboxes a task's hosts say are destroyed, by host id. The end is
 * permanent, and the sandbox list drops them.
 */
export const useEndedSandboxesStore = create<EndedSandboxes>(() => ({
  hostIds: new Set(),
}));

/** Takes in the ends a task's hosts answer with. */
export function recordEndedSandboxes(
  hosts: readonly Pick<TaskHostRow, "hostId" | "sandboxEnd">[],
): void {
  const { hostIds } = useEndedSandboxesStore.getState();
  const ended = hosts
    .filter((host) => host.sandboxEnd !== null && !hostIds.has(host.hostId))
    .map((host) => host.hostId);
  if (ended.length === 0) return;
  useEndedSandboxesStore.setState({
    hostIds: new Set([...hostIds, ...ended]),
  });
}

export function forgetEndedSandboxes(): void {
  useEndedSandboxesStore.setState({ hostIds: new Set() });
}

clearOnAccountChange(forgetEndedSandboxes);
