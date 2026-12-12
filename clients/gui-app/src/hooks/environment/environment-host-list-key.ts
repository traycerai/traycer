import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import type { HostRpcRegistry } from "@/lib/host";
import { SECRET_READS } from "@/lib/environment/delta-fed-reads";
import { hostQueryKeys } from "@/lib/query-keys";

const HOST_LIST_METHOD = "environment.host.list";

/**
 * The account-wide read that carries the reader's role in each configuration.
 * It takes no `environmentId`, so it is matched by method alone.
 */
const ENVIRONMENT_LIST_METHOD = "environment.list";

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
  "environment.configuration.mcpServers.list",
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
  "environment.configuration.skills.list",
  "environment.configuration.skills.state",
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
  void queryClient.invalidateQueries({
    predicate: (query) =>
      configurationReadMatches(query.queryKey, environmentId, reads),
  });
}

/**
 * Marks only the named reads of one environment stale, on every requesting
 * host, and nothing else: no directory, no role, no provider keys, no host
 * list. For a write that must converge the projections its own requests
 * changed without pulling an account-wide read behind it.
 */
export function invalidateEnvironmentReads(
  queryClient: QueryClient,
  environmentId: string,
  reads: ReadonlyArray<keyof HostRpcRegistry & string>,
): void {
  void queryClient.invalidateQueries({
    predicate: (query) =>
      environmentReadMatches(query.queryKey, environmentId, reads),
  });
}

/**
 * Makes the reads a committed request moved answer from after that commit.
 *
 * An invalidation alone cannot promise that. A key whose first read is still
 * in flight has no data to restart from, so the invalidation joins that read,
 * takes its pre-commit answer and clears the staleness it has just set
 * (query-core 5.101.4, `query.ts` fetch). Cancelling leaves the key idle, so
 * the read the invalidation then starts is a new one, issued after the
 * commit. A key that does hold data restarts either way.
 */
export async function convergeAfterCommit(
  queries: QueryClient,
  filters: QueryFilters,
): Promise<void> {
  await queries.cancelQueries(filters, { revert: false, silent: true });
  await queries.invalidateQueries(filters, { cancelRefetch: true });
}

/** Matches only the named reads of one environment, on every requesting host. */
export function environmentReadMatches(
  queryKey: readonly unknown[],
  environmentId: string,
  reads: ReadonlyArray<keyof HostRpcRegistry & string>,
): boolean {
  return reads.some(
    (method) => readEnvironmentId(queryKey, method) === environmentId,
  );
}

/** Matches the configuration reads shared by writes and revision recovery. */
export function configurationReadMatches(
  queryKey: readonly unknown[],
  environmentId: string,
  reads: ReadonlyArray<keyof HostRpcRegistry & string>,
): boolean {
  return (
    (queryKey[0] === "cloud-provider-keys" && queryKey[3] === environmentId) ||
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
  void queryClient.invalidateQueries({
    predicate: (query) =>
      matchesPlacementList(query.queryKey) ||
      (hostId !== null &&
        query.queryKey[1] === hostId &&
        hostQueryKeys.matchesMethodOnAnyHost(
          query.queryKey,
          "environment.status",
        )),
  });
}
