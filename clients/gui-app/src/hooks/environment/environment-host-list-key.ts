import {
  afterPlacement,
  awaitsPlacement,
  useAwaitsPlacement,
  holdPlacementQuery,
} from "@/lib/query/placement-read";
import type { QueryClient } from "@tanstack/react-query";
import type { IdleSandboxes } from "@traycer-clients/shared/environment/configuration-hosts";
import type { HostRpcRegistry } from "@/lib/host";
import { SECRET_READS } from "@/lib/environment/delta-fed-reads";
import { hostQueryKeys } from "@/lib/query-keys";
import { cloudProviderKeyKeys } from "@/lib/query-keys/cloud-provider-key-keys";
import { matchesConnectorNamesRead } from "@/lib/query-keys/host-override-keys";

const HOST_LIST_METHOD = "environment.host.list";
const MCP_SERVERS_LIST_METHOD = "environment.configuration.mcpServers.list";

/**
 * The account-wide read that carries the reader's role in each configuration.
 * It takes no `environmentId`, so it is matched by method alone.
 */
const ENVIRONMENT_LIST_METHOD = "environment.list";

/**
 * What a host list's key adds after the viewer: nothing for the Settings pages'
 * list, so the list that also carries idle sandboxes is an entry apart.
 */
export function hostListKeyIdentity(
  idleSandboxes: IdleSandboxes,
): readonly IdleSandboxes[] {
  return idleSandboxes === "listed" ? [idleSandboxes] : [];
}

/** Either of an environment's two host lists, not its reports or a host's variables. */
function isHostList(queryKey: readonly unknown[]): boolean {
  return (
    hostListEnvironmentId(queryKey) !== null &&
    (queryKey.length === 5 || queryKey[5] === "listed")
  );
}

/**
 * The environment a `method` key asks about, under any host scope
 * (`["host", hostId?, method, { environmentId }, ...]`); `null` for any other
 * key.
 */
function readEnvironmentId(
  queryKey: readonly unknown[],
  method: string,
): string | null {
  if (!hostQueryKeys.matchesMethodOnAnyHost(queryKey, method)) return null;
  const params = queryKey[queryKey.indexOf(method) + 1];
  if (
    typeof params === "object" &&
    params !== null &&
    "environmentId" in params &&
    typeof params.environmentId === "string"
  ) {
    return params.environmentId;
  }
  return null;
}

/** The environment any of `methods`' keys asks about, or `null`. */
export function environmentIdOfRead(
  queryKey: readonly unknown[],
  methods: ReadonlyArray<keyof HostRpcRegistry & string>,
): string | null {
  for (const method of methods) {
    const environmentId = readEnvironmentId(queryKey, method);
    if (environmentId !== null) return environmentId;
  }
  return null;
}

/** The environment an `environment.host.list` key asks about, or `null`. */
export function hostListEnvironmentId(
  queryKey: readonly unknown[],
): string | null {
  return readEnvironmentId(queryKey, HOST_LIST_METHOD);
}

/**
 * Reads whose source moves with the configuration's apply position.
 */
export const CONFIGURATION_ITEM_READS = [
  "environment.configuration.items",
  MCP_SERVERS_LIST_METHOD,
  "environment.members",
  "environment.members.seats",
  "environment.plans.list",
] as const;

/** authn moves the revision on every committed change, a secret's included. */
export const REVISION_MOVED_READS = [
  ...CONFIGURATION_ITEM_READS,
  ...SECRET_READS,
  "environment.notices",
] as const;

/** Focus and stale-write recovery also refresh independent receipt/room state. */
export const CONFIGURATION_READS = [
  ...CONFIGURATION_ITEM_READS,
  "environment.configuration.guide.get",
  "environment.secrets.list",
  "environment.secrets.versions",
  "environment.notices",
] as const;

/**
 * A configuration write moves `reads` of that environment, and its delivery
 * reports, under EVERY requesting host. The configuration is one record, but
 * each host's answer to a read is cached apart:
 * a page that read on the surface host while its write ran on the viewing
 * host (`TeamViewingHostBinding`) would otherwise keep the old answer, and
 * send its revision with the next write.
 *
 * The reader's own role moves with them. It comes from `environment.list`, so
 * that read is marked stale here too: without it a page kept the form its old
 * role was given long after its items had been read again, while every page
 * whose content changes shape for the new role appeared to switch at once.
 *
 * The cost is an account-wide read, refetched once per active
 * `environment.list` key — one on a pooled build, one per host scope
 * otherwise — on focus, stale-write recovery, and configuration writes.
 * Revision recovery uses the same matcher in its combined invalidation so
 * overlapping pool reads are refreshed only once.
 */
export function invalidateConfigurationReads(
  queryClient: QueryClient,
  environmentId: string,
  reads: ReadonlyArray<keyof HostRpcRegistry & string>,
): void {
  void refreshConfigurationReads(queryClient, environmentId, reads);
}

/** `invalidateConfigurationReads`, settling once the reads on screen have answered or failed. */
export function refreshConfigurationReads(
  queryClient: QueryClient,
  environmentId: string,
  reads: ReadonlyArray<keyof HostRpcRegistry & string>,
): Promise<void> {
  return queryClient.invalidateQueries({
    predicate: (query) =>
      configurationReadMatches(query.queryKey, environmentId, reads),
  });
}

/** A first revision verifies item reads, without replacing a fresh directory or placement. */
export function confirmInitialConfiguration(
  queries: QueryClient,
  environmentId: string,
): void {
  void queries.invalidateQueries({
    predicate: ({ queryKey }) =>
      configurationReadMatches(queryKey, environmentId, REVISION_MOVED_READS) &&
      !hostQueryKeys.matchesMethodOnAnyHost(
        queryKey,
        ENVIRONMENT_LIST_METHOD,
      ) &&
      !isHostList(queryKey),
  });
}

/** `configurationReadMatches` without the account-wide `environment.list`. */
export function ownConfigurationReadMatches(
  queryKey: readonly unknown[],
  environmentId: string,
  reads: ReadonlyArray<keyof HostRpcRegistry & string>,
): boolean {
  return (
    !hostQueryKeys.matchesMethodOnAnyHost(queryKey, ENVIRONMENT_LIST_METHOD) &&
    configurationReadMatches(queryKey, environmentId, reads)
  );
}

/** Matches the configuration reads shared by writes and revision recovery. */
export function configurationReadMatches(
  queryKey: readonly unknown[],
  environmentId: string,
  reads: ReadonlyArray<keyof HostRpcRegistry & string>,
): boolean {
  return (
    cloudProviderKeyKeys.isRecordsOf(queryKey, environmentId) ||
    (reads.includes(MCP_SERVERS_LIST_METHOD) &&
      matchesConnectorNamesRead(queryKey, environmentId)) ||
    hostQueryKeys.matchesMethodOnAnyHost(queryKey, ENVIRONMENT_LIST_METHOD) ||
    [HOST_LIST_METHOD, ...reads].some(
      (method) => readEnvironmentId(queryKey, method) === environmentId,
    )
  );
}

function matchesPlacementList(queryKey: readonly unknown[]): boolean {
  return [ENVIRONMENT_LIST_METHOD, HOST_LIST_METHOD].some((method) =>
    hostQueryKeys.matchesMethodOnAnyHost(queryKey, method),
  );
}

/** Re-ask placement on opening while mounted readers keep showing the answer. */
export function refreshEnvironmentHostLists(queryClient: QueryClient): void {
  void queryClient.invalidateQueries(
    {
      predicate: (query) => matchesPlacementList(query.queryKey),
    },
    { cancelRefetch: true },
  );
}

/** Owner and placement writes move both reads, including when the reply was lost. */
export function refreshComputerPlacementReads(
  queryClient: QueryClient,
  hostId: string | null,
): void {
  // An invalidation joins a first read with no cached data. Its answer
  // could predate execute, so cancel just this computer's old status first.
  const status =
    hostId === null
      ? undefined
      : queryClient.getQueryCache().find({
          queryKey: hostQueryKeys.method<HostRpcRegistry, "environment.status">(
            hostId,
            "environment.status",
            {},
          ),
          exact: true,
        });
  void afterPlacement(status, () =>
    queryClient.invalidateQueries({
      predicate: (query) =>
        matchesPlacementList(query.queryKey) ||
        (hostId !== null &&
          query.queryKey[1] === hostId &&
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "environment.status",
          )),
    }),
  );
}

// The list can keep painting other rows. Only a success after cancellation
// can settle the moved computer, even if structural sharing reuses the data.
const preMoveLists = new WeakMap<object, Map<string, "leaving" | "arriving">>();

export function useUnsettledHosts(client: QueryClient, hash: string | null) {
  const query = hash === null ? undefined : client.getQueryCache().get(hash);
  const waiting = useAwaitsPlacement(query);
  return query && waiting ? preMoveLists.get(query) : undefined;
}

export function unsettledHosts(query: object | undefined) {
  return query && awaitsPlacement(query) ? preMoveLists.get(query) : undefined;
}

export function refreshMovedHostLists(
  client: QueryClient,
  userId: string,
  move: {
    readonly hostId: string;
    readonly sourceEnvironmentId: string | null;
    readonly targetEnvironmentId: string | null;
  },
) {
  for (const query of client.getQueryCache().getAll()) {
    const id = hostListEnvironmentId(query.queryKey);
    if (
      !id ||
      query.queryKey[4] !== userId ||
      (id !== move.sourceEnvironmentId && id !== move.targetEnvironmentId)
    )
      continue;
    const changes = new Map(unsettledHosts(query));
    changes.set(
      move.hostId,
      id === move.targetEnvironmentId ? "arriving" : "leaving",
    );
    // Block dispatch immediately. An old request that already resolved can
    // still write its response while cancellation is settling.
    preMoveLists.set(query, changes);
    holdPlacementQuery(client, query, () =>
      client.invalidateQueries({ queryKey: query.queryKey, exact: true }),
    );
  }
}
