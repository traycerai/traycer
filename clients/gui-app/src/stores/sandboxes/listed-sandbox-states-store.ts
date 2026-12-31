import { create } from "zustand";
import type {
  SandboxMember,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { TaskHostRow } from "@traycer/protocol/host/task-host-summary";
import { clearOnAccountChange } from "@/stores/auth/clear-on-account-change";

type SandboxState = SandboxSummary["state"];

export function blocksDraftConnection(row: {
  readonly state: SandboxState | null;
  readonly frozen: boolean;
}): boolean {
  return (
    row.frozen ||
    (row.state !== null &&
      row.state !== "creating" &&
      row.state !== "starting" &&
      row.state !== "resuming" &&
      row.state !== "awake")
  );
}

interface ListedSandboxStates {
  /** A single lifecycle answer can rule out a speculative start even before the first full list. */
  readonly blockedDraftConnections: ReadonlySet<string>;
  /** Lookup hints only. A destroyed sandbox disappears from the next list. */
  readonly sandboxIds: ReadonlyMap<string, string>;
  /**
   * What the sandbox list last said of each sandbox, by its host id. `null`
   * until the list has been read, and while it cannot be.
   */
  readonly byHostId: Readonly<Partial<Record<string, SandboxState>>> | null;
}

/** For routing that runs outside a component, where no query can be read. */
export const useListedSandboxStatesStore = create<ListedSandboxStates>(() => ({
  byHostId: null,
  blockedDraftConnections: new Set(),
  sandboxIds: new Map(),
}));

export function rememberSandboxIds(rows: readonly SandboxSummary[]): void {
  const { sandboxIds } = useListedSandboxStatesStore.getState();
  if (rows.every((row) => sandboxIds.get(row.hostId) === row.id)) return;
  const next = new Map(sandboxIds);
  for (const row of rows) next.set(row.hostId, row.id);
  useListedSandboxStatesStore.setState({ sandboxIds: next });
}

/** Takes in a whole answer of the list. */
export function recordListedSandboxStates(
  rows: readonly SandboxSummary[],
): void {
  for (const row of rows) recordListedEnd(row);
  rememberSandboxIds(rows);
  useListedSandboxStatesStore.setState({
    blockedDraftConnections: new Set(
      rows.filter(blocksDraftConnection).map((row) => row.hostId),
    ),
    byHostId: Object.fromEntries(rows.map((row) => [row.hostId, row.state])),
  });
}

/** Takes in the one row a lifecycle request answered with. */
export function recordListedSandboxState(row: SandboxSummary): void {
  rememberSandboxIds([row]);
  recordListedEnd(row);
  const { byHostId, blockedDraftConnections } =
    useListedSandboxStatesStore.getState();
  const blocked = blocksDraftConnection(row);
  let next = blockedDraftConnections;
  if (blocked !== blockedDraftConnections.has(row.hostId)) {
    const updated = new Set(blockedDraftConnections);
    if (blocked) updated.add(row.hostId);
    else updated.delete(row.hostId);
    next = updated;
  } else if (byHostId === null) return;
  useListedSandboxStatesStore.setState({
    blockedDraftConnections: next,
    byHostId:
      byHostId === null ? null : { ...byHostId, [row.hostId]: row.state },
  });
}

/** The list cannot be read: what it said before counts no more. */
export function forgetListedSandboxStates(): void {
  useListedSandboxStatesStore.setState({ byHostId: null });
}

clearOnAccountChange(() =>
  useListedSandboxStatesStore.setState(
    useListedSandboxStatesStore.getInitialState(),
    true,
  ),
);

interface Attribution {
  readonly name: string;
  readonly actor: string | SandboxMember;
  readonly at: number;
}

interface EndedSandboxes {
  readonly details: ReadonlyMap<string, Attribution>;
  readonly hostIds: ReadonlySet<string>;
}

/**
 * Sandboxes confirmed destroyed by the task hosts or sandbox service. The end is
 * permanent, and the sandbox list drops them.
 */
export const useEndedSandboxesStore = create<EndedSandboxes>(() => ({
  hostIds: new Set(),
  details: new Map(),
}));

/** Takes in the ends a task's hosts answer with. */
export function recordEndedSandboxes(
  hosts: readonly (Pick<TaskHostRow, "hostId" | "sandboxEnd"> &
    Partial<Pick<TaskHostRow, "label">>)[],
): void {
  for (const { hostId, label, sandboxEnd } of hosts) {
    if (!sandboxEnd) continue;
    recordConfirmedSandboxEnd(
      hostId,
      sandboxEnd.actor
        ? {
            name: label ?? "This sandbox",
            actor: sandboxEnd.actor,
            at: sandboxEnd.destroyedAt,
          }
        : null,
    );
  }
}

export function recordListedEnd(row: SandboxSummary): void {
  if (row.state !== "destroyed") return;
  const op = row.operation;
  recordConfirmedSandboxEnd(
    row.hostId,
    op?.state === "destroyed" && op.actor !== null && op.cause === "verb"
      ? { name: row.displayName, actor: op.actor, at: op.at }
      : null,
  );
}

// A local press can suppress stream faults before the service replies. Never
// use that optimistic record for attribution, even after learning of the end.
export function recordConfirmedSandboxEnd(
  hostId: string,
  detail: Attribution | null,
): void {
  const { hostIds, details } = useEndedSandboxesStore.getState();
  if (hostIds.has(hostId) && (!detail || details.has(hostId))) return;
  useEndedSandboxesStore.setState({
    hostIds: hostIds.has(hostId) ? hostIds : new Set(hostIds).add(hostId),
    details: detail ? new Map(details).set(hostId, detail) : details,
  });
}

export function forgetEndedSandboxes(): void {
  useEndedSandboxesStore.setState({ hostIds: new Set(), details: new Map() });
}

clearOnAccountChange(forgetEndedSandboxes);

export function useConfirmedSandboxEnd(hostId: string | null): boolean {
  return useEndedSandboxesStore(
    (state) => hostId !== null && state.hostIds.has(hostId),
  );
}
