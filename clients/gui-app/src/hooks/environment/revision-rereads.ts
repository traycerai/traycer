import type { Query, QueryClient } from "@tanstack/react-query";
import type { EnvironmentProfileRecords } from "@traycer-clients/shared/host-client/profile-record-actions";
import type { HostRpcRegistry } from "@/lib/host";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import { SECRET_READS } from "@/lib/environment/delta-fed-reads";
import {
  beginRetry,
  beginRound,
  noteCheckedRevision,
  readsAtRevision,
  type ListMovedBy,
} from "@/lib/environment/revision-reads";
import { cloudProviderKeyKeys } from "@/lib/query-keys/cloud-provider-key-keys";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import {
  REVISION_MOVED_READS,
  configurationReadMatches,
  ownConfigurationReadMatches,
  refreshConfigurationReads,
} from "./environment-host-list-key";

type Reads = ReadonlyArray<keyof HostRpcRegistry & string>;

export const ITEM_READS = ["environment.configuration.items"] as const;

/** A connector is its server's row and its item, read as one list. */
const CONNECTOR_READS = ["environment.configuration.mcpServers.list"] as const;

/**
 * Where no saved item shows: who is in the environment, its plans and its
 * secrets. An account's item gives its plan the binding version the plans list
 * answers, which nothing here reads from that list.
 */
const READS_BESIDE_ITEMS = [
  "environment.members",
  "environment.members.seats",
  "environment.plans.list",
  ...SECRET_READS,
] as const;

function isOverrideSummary(
  queryKey: readonly unknown[],
  environmentId: string,
): boolean {
  return hostOverrideQueryKeys
    .summaries(environmentId)
    .every((part, index) => queryKey[index] === part);
}

/** Whether a new revision of the environment can show in this read. */
function movesWithRevision(
  queryKey: readonly unknown[],
  environmentId: string,
): boolean {
  return (
    configurationReadMatches(queryKey, environmentId, REVISION_MOVED_READS) ||
    // Each override's `effectiveEnvOs` follows the environment's rows.
    isOverrideSummary(queryKey, environmentId)
  );
}

/**
 * Which changes the read can show, for a read that need not be asked twice for
 * one revision. Null for one that always is: `environment.list` is built from a
 * directory that may have been read earlier, and notices follow every save.
 */
function listMovedBy(
  queryKey: readonly unknown[],
  environmentId: string,
): ListMovedBy | null {
  const matches = (reads: Reads): boolean =>
    ownConfigurationReadMatches(queryKey, environmentId, reads);
  // The host list and the provider keys are matched with any reads.
  if (matches(ITEM_READS) || isOverrideSummary(queryKey, environmentId)) {
    return "any change";
  }
  if (matches(CONNECTOR_READS)) return "connector items";
  return matches(READS_BESIDE_ITEMS) ? "all but items" : null;
}

/** The revision the accounts' list itself says it was read at; null for any other read. */
function namedRevision(
  queries: QueryClient,
  { queryKey }: Query,
  environmentId: string,
): bigint | null {
  if (!cloudProviderKeyKeys.isRecordsOf(queryKey, environmentId)) return null;
  const named =
    queries.getQueryData<EnvironmentProfileRecords>(
      queryKey,
    )?.environmentRevision;
  return named === undefined || named === null ? null : BigInt(named);
}

/** Whether what the entry shows, or the answer it waits for, is as new as `revision`. */
function isAtRevision(
  queries: QueryClient,
  query: Query,
  environmentId: string,
  revision: bigint,
): boolean {
  const named = namedRevision(queries, query, environmentId);
  if (named !== null && named >= revision) return true;
  const movedBy = listMovedBy(query.queryKey, environmentId);
  return (
    movedBy !== null &&
    readsAtRevision(queries, query, { environmentId, revision }, movedBy)
  );
}

/** Whether a read that has no answer yet is out: asking again only joins it. */
export function firstReadsUnderWay(
  queries: QueryClient,
  environmentId: string,
): boolean {
  return queries
    .getQueryCache()
    .getAll()
    .some(
      ({ queryKey, state }) =>
        state.fetchStatus !== "idle" &&
        state.data === undefined &&
        movesWithRevision(queryKey, environmentId),
    );
}

/**
 * The service holds the environment at `revision`. The first caller to learn of
 * a revision asks again every read it can show in, once; a read on screen that
 * is already as new is left alone. A later one asks only for what failed since.
 */
export function rereadAtRevision(
  queries: QueryClient,
  environmentId: string,
  revision: bigint,
): void {
  noteCheckedRevision(queries, environmentId, revision);
  if (!beginRound(queries, environmentId, revision)) {
    retryReadsBehindRevision(queries, environmentId, revision);
    return;
  }
  askAgain(
    queries,
    (query) =>
      movesWithRevision(query.queryKey, environmentId) &&
      !(
        query.isActive() &&
        isAtRevision(queries, query, environmentId, revision)
      ),
  );
}

/** Asks again every read a revision can show in, after a check that named none. */
export function rereadUnchecked(
  queries: QueryClient,
  environmentId: string,
): void {
  invalidate(queries, ({ queryKey }) =>
    movesWithRevision(queryKey, environmentId),
  );
}

/**
 * Asks again the reads on screen whose own read for `revision` failed or was
 * cancelled: the round does not come back for them. Once each for a revision,
 * so one the service keeps refusing is not sent on every check.
 */
export function retryReadsBehindRevision(
  queries: QueryClient,
  environmentId: string,
  revision: bigint,
): void {
  askAgain(
    queries,
    (query) =>
      movesWithRevision(query.queryKey, environmentId) &&
      query.isActive() &&
      query.state.fetchStatus === "idle" &&
      isBehind(queries, query, environmentId, revision) &&
      beginRetry(queries, query, revision),
  );
}

function isBehind(
  queries: QueryClient,
  query: Query,
  environmentId: string,
  revision: bigint,
): boolean {
  if (query.state.isInvalidated) return true;
  // Data written by hand clears that mark without having read anything.
  return (
    listMovedBy(query.queryKey, environmentId) === "any change" &&
    !isAtRevision(queries, query, environmentId, revision)
  );
}

/**
 * Asks again the entries that need it. A read under way may hold the list from
 * before the change. With data on screen it is restarted, and the caller that
 * began it gets the new read's answer. Any other finishes first and is asked
 * again once it has settled: without data an invalidation would only join it,
 * and off screen its answer would clear the mark. None is cancelled without a
 * new read in its place, which would give that caller the data from before it.
 */
export function askAgain(
  queries: QueryClient,
  needsIt: (query: Query) => boolean,
): void {
  const entries = queries.getQueryCache().getAll().filter(needsIt);
  const settling = new Set(entries.filter(settlesFirst));
  const ready = new Set(entries.filter((query) => !settling.has(query)));
  if (ready.size > 0) invalidate(queries, (query) => ready.has(query));
  for (const entry of settling) {
    void Promise.allSettled([entry.promise]).then(() =>
      invalidate(queries, (query) => query === entry && needsIt(query)),
    );
  }
}

function settlesFirst(query: Query): boolean {
  return (
    query.state.fetchStatus !== "idle" &&
    (query.state.data === undefined || !query.isActive())
  );
}

function invalidate(
  queries: QueryClient,
  predicate: (query: Query) => boolean,
): void {
  void queries.invalidateQueries({ predicate }).catch(ignoreError);
}

/**
 * Asks again the `reads` of an environment an item was written in. A stored
 * item leaves out `environment.list`, which carries the reader's own role; one
 * that was refused asks it too, for the role may be what refused it.
 */
export function refreshReadsAfterItemWrite(
  queries: QueryClient,
  environmentId: string,
  stored: boolean,
  reads: Reads,
): Promise<void> {
  if (!stored) return refreshConfigurationReads(queries, environmentId, reads);
  return queries.invalidateQueries({
    predicate: ({ queryKey }) =>
      ownConfigurationReadMatches(queryKey, environmentId, reads),
  });
}
