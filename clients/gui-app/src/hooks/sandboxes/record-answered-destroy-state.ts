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

/**
 * The destroy answer, written onto every record the Hosts page falls back to
 * when the sandbox list omits the row. The list write itself awaits a cancel,
 * so these land first, in the same turn. A later read of any of them replaces
 * this. A directory that cannot record an answer (the press-answer fakes) is
 * left alone; the registry and the environment host list still take the row.
 */
export function recordAnsweredDestroyState(
  client: QueryClient,
  directory: HostDirectoryService | null,
  row: SandboxSummary,
  isCurrentAccount: () => boolean,
): void {
  if (!isCurrentAccount()) return;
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
  for (const query of client.getQueryCache().findAll({ queryKey: ["host-picker"] })) {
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
 * automation read. Anything that is not a host-registry answer stays as it is,
 * so this write cannot replace the list the verb just recorded.
 */
function rewriteRegisteredHosts(
  current: unknown,
  row: SandboxSummary,
): unknown {
  if (!isHostListResponse(current)) return current;
  const frozen = isSandboxFrozenInEffect(row.state, row.frozen);
  let changed = false;
  const hosts = current.hosts.map((host) =>
    rewriteRegisteredHost(host, row, frozen, () => {
      changed = true;
    }),
  );
  return changed ? { ...current, hosts } : current;
}

function rewriteRegisteredHost(
  host: HostListItem,
  row: SandboxSummary,
  frozen: boolean,
  markChanged: () => void,
): HostListItem {
  if (
    host.hostId !== row.hostId ||
    (host.sandboxState === row.state && host.sandboxFrozen === frozen)
  ) {
    return host;
  }
  markChanged();
  return { ...host, sandboxState: row.state, sandboxFrozen: frozen };
}

function isHostListResponse(data: unknown): data is HostListResponse {
  if (typeof data !== "object" || data === null || !("hosts" in data)) {
    return false;
  }
  const hosts: unknown = data.hosts;
  return (
    Array.isArray(hosts) &&
    hosts.every(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        "hostId" in item &&
        typeof item.hostId === "string",
    )
  );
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
  query: Query<unknown, Error, unknown, readonly unknown[]>,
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
  return (
    Array.isArray(hosts) &&
    hosts.every(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        "hostId" in item &&
        typeof item.hostId === "string",
    )
  );
}

function rewriteEnvHosts(data: EnvHostList, row: SandboxSummary): EnvHostList {
  let changed = false;
  const hosts = data.hosts.map((host) => {
    if (host.hostId !== row.hostId || host.sandboxState === row.state) {
      return host;
    }
    changed = true;
    return { ...host, sandboxState: row.state };
  });
  return changed ? { ...data, hosts } : data;
}
