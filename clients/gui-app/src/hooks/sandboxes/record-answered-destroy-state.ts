import { ScopedRegisteredHosts } from "@/lib/host/scoped-registered-hosts";
import type { Query, QueryClient } from "@tanstack/react-query";
import { isSandboxFrozenInEffect } from "@traycer-clients/shared/host-client/sandbox-control";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type {
  HostListItem,
  HostListResponse,
  HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type { HostDirectoryService } from "@/lib/host";
import { authQueryKeys, hostQueryKeys } from "@/lib/query-keys";
import { clearOnAccountChange } from "@/stores/auth/clear-on-account-change";

type AnsweredDestroyState = Extract<
  HostSandboxState,
  "destroying" | "destroyed"
>;

interface AnsweredDestroyMark {
  readonly state: AnsweredDestroyState;
  readonly readOrder: number;
}

const answeredDestroyMarks = new Map<string, AnsweredDestroyMark>();
let sandboxListReadOrder = 0;
let lastAppliedListRead = 0;

/**
 * The destroy answer still standing for this host. Only a later sandbox read
 * showing this host in a state outside the destroy drops it. A hosts-table read never does.
 */
export function answeredDestroyState(hostId: string): HostSandboxState | null {
  return answeredDestroyMarks.get(hostId)?.state ?? null;
}

/** A mark belongs to the account that pressed: a sign-out or a switch drops them all. */
function clearAnsweredDestroyMarks(): void {
  answeredDestroyMarks.clear();
  lastAppliedListRead = 0;
}

function isAnsweredDestroyState(
  state: HostSandboxState,
): state is AnsweredDestroyState {
  return state === "destroying" || state === "destroyed";
}

/**
 * The shared send order of list and one-row reads. Called when the read is sent, before
 * it is awaited, so a response already in flight cannot outrank an answer
 * that landed while it was out.
 */
export function noteSandboxListReadStarted(): number {
  sandboxListReadOrder += 1;
  return sandboxListReadOrder;
}

/** Orders sandbox reads within this window, independently of the clock. */
export function sandboxListReadBoundary(): number {
  return sandboxListReadOrder;
}

/**
 * Drops a mark when this list read was sent after the answer and lists the
 * host in a state outside the destroy: the destroy failed or was undone. An
 * older read, a read that omits the host, and a read that lists it as
 * destroying or destroyed leave the answered state in place.
 */
export function releaseAnsweredDestroysCoveredByList(
  sandboxes: readonly Pick<SandboxSummary, "hostId" | "state">[],
  readOrder: number,
): void {
  if (answeredDestroyMarks.size === 0 || readOrder <= lastAppliedListRead)
    return;
  // Even an omission supersedes older list answers for this account.
  lastAppliedListRead = readOrder;
  const kept = new Set<string>();
  for (const { hostId, state } of sandboxes) {
    const mark = answeredDestroyMarks.get(hostId);
    if (mark === undefined || readOrder <= mark.readOrder || kept.has(hostId)) {
      continue;
    }
    // Only the first listed row for a host decides its state.
    if (isAnsweredDestroyState(state)) kept.add(hostId);
    else answeredDestroyMarks.delete(hostId);
  }
}

/**
 * Drops a host's destroy mark when a one-row read sent after the answer shows
 * that host in a state outside the destroy, without touching any other host.
 */
export function releaseAnsweredDestroyCoveredByRow(
  row: Pick<SandboxSummary, "hostId" | "state">,
  readOrder: number,
): void {
  const mark = answeredDestroyMarks.get(row.hostId);
  if (mark === undefined || readOrder <= mark.readOrder) return;
  if (!isAnsweredDestroyState(row.state))
    answeredDestroyMarks.delete(row.hostId);
}

/**
 * The destroy answer, written onto every record the Hosts page falls back to
 * when the sandbox list omits the row. The list write itself awaits a cancel,
 * so these land first, in the same turn. A later read of any of them replaces
 * its cache; the mark above keeps a destroying or destroyed answer until a
 * sandbox-list read sent after it lists the host in another state. A
 * directory that cannot record an answer (the press-answer fakes) is left
 * alone; the registry and the environment host list still take the row.
 */
export function recordAnsweredDestroyState(
  client: QueryClient,
  directory: HostDirectoryService | null,
  row: SandboxSummary,
  isCurrentAccount: () => boolean,
): void {
  if (!isCurrentAccount()) return;
  if (isAnsweredDestroyState(row.state)) {
    clearOnAccountChange(clearAnsweredDestroyMarks);
    answeredDestroyMarks.set(row.hostId, {
      state: row.state,
      readOrder: sandboxListReadOrder,
    });
  }
  const entries = noteDirectory(directory, row);
  if (entries !== null) patchHostPicker(client, entries);
  // Cancel without waiting: awaiting it would open the window this write closes.
  void client.cancelQueries({ queryKey: authQueryKeys.registeredHostsAll() });
  patchRegisteredHosts(client, row);
  patchEnvironmentHosts(client, row);
}

function noteDirectory(
  directory: HostDirectoryService | null,
  row: SandboxSummary,
): readonly HostDirectoryEntry[] | null {
  if (directory === null || !answersSandboxState(directory)) return null;
  directory.noteAnsweredSandboxState(row.hostId, row.state);
  return directory.snapshot();
}

function answersSandboxState(directory: object): directory is {
  noteAnsweredSandboxState(hostId: string, state: HostSandboxState): void;
  snapshot(): readonly HostDirectoryEntry[];
} {
  if (!("noteAnsweredSandboxState" in directory)) return false;
  if (typeof directory.noteAnsweredSandboxState !== "function") return false;
  if (!("snapshot" in directory)) return false;
  return typeof directory.snapshot === "function";
}

function patchHostPicker(
  client: QueryClient,
  entries: readonly HostDirectoryEntry[],
): void {
  for (const query of client
    .getQueryCache()
    .findAll({ queryKey: ["host-picker"] })) {
    if (query.queryKey[1] === "missing" || query.state.data === undefined) {
      continue;
    }
    client.setQueryData(query.queryKey, entries);
  }
}

function patchRegisteredHosts(client: QueryClient, row: SandboxSummary): void {
  client.setQueriesData(
    { queryKey: authQueryKeys.registeredHostsAll() },
    (current: unknown) => rewriteRegisteredHosts(current, row),
  );
}

/**
 * `registeredHostsAll` is also the prefix of the sandbox list and the
 * automation read. Returning even the same data records a successful read,
 * so skip every query whose registry rows did not change.
 */
function rewriteRegisteredHosts(
  current: unknown,
  row: SandboxSummary,
): unknown {
  if (!isHostListResponse(current)) return undefined;
  const frozen = isSandboxFrozenInEffect(row.state, row.frozen);
  if (current instanceof ScopedRegisteredHosts)
    return current.mapHosts((host) => rewriteRegisteredHost(host, row, frozen));
  const previous = current.hosts;
  const hosts = previous.map((host) =>
    rewriteRegisteredHost(host, row, frozen),
  );
  for (let index = 0; index < hosts.length; index += 1) {
    if (hosts[index] !== previous[index]) {
      return { ...current, hosts };
    }
  }
  return undefined;
}

function rewriteRegisteredHost(
  host: HostListItem,
  row: SandboxSummary,
  frozen: boolean,
): HostListItem {
  if (
    host.hostId !== row.hostId ||
    (host.sandboxState === row.state && host.sandboxFrozen === frozen)
  ) {
    return host;
  }
  return { ...host, sandboxState: row.state, sandboxFrozen: frozen };
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function hasStringHostId(item: unknown): item is { readonly hostId: string } {
  if (typeof item !== "object" || item === null || !("hostId" in item)) {
    return false;
  }
  return typeof item.hostId === "string";
}

function isHostListResponse(data: unknown): data is HostListResponse {
  if (typeof data !== "object" || data === null || !("hosts" in data)) {
    return false;
  }
  const hosts: unknown = data.hosts;
  if (!isUnknownArray(hosts)) return false;
  for (const item of hosts) {
    if (!hasStringHostId(item)) return false;
  }
  return true;
}

function patchEnvironmentHosts(client: QueryClient, row: SandboxSummary): void {
  for (const query of client.getQueryCache().findAll()) {
    if (
      !hostQueryKeys.matchesMethodOnAnyHost(
        query.queryKey,
        "environment.host.list",
      )
    ) {
      continue;
    }
    rewriteEnvironmentQuery(client, query, row);
  }
}

function rewriteEnvironmentQuery(
  client: QueryClient,
  query: Query<unknown, Error, unknown>,
  row: SandboxSummary,
): void {
  const data: unknown = query.state.data;
  if (!isEnvHostList(data)) return;
  const next = rewriteEnvHosts(data, row);
  if (next !== data) client.setQueryData(query.queryKey, next);
}

interface EnvHostList {
  readonly hosts: readonly EnvHostRow[];
}

interface EnvHostRow {
  readonly hostId: string;
  readonly sandboxState?: string | null;
}

function isEnvHostList(data: unknown): data is EnvHostList {
  if (typeof data !== "object" || data === null || !("hosts" in data)) {
    return false;
  }
  const hosts: unknown = data.hosts;
  if (!isUnknownArray(hosts)) return false;
  for (const item of hosts) {
    if (!hasStringHostId(item)) return false;
  }
  return true;
}

function rewriteEnvHosts(data: EnvHostList, row: SandboxSummary): EnvHostList {
  const hosts = data.hosts.map((host) => {
    if (host.hostId !== row.hostId || host.sandboxState === row.state) {
      return host;
    }
    return { ...host, sandboxState: row.state };
  });
  for (let index = 0; index < hosts.length; index += 1) {
    if (hosts[index] !== data.hosts[index]) return { ...data, hosts };
  }
  return data;
}
