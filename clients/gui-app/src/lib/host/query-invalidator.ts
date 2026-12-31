import type { Query, QueryClient } from "@tanstack/react-query";
import type { IHostQueryInvalidator } from "@traycer-clients/shared/host-client/host-client";
import type { AvailabilityRecoveryKind } from "@traycer-clients/shared/host-transport/availability-recovery-kind";
import { appLogger } from "@/lib/logger";
import { isCloudEpicTasksQueryKey, queryKeys } from "@/lib/query-keys";
import {
  cloudEpicTasksPageIdentityFromQueryKey,
  endCloudEpicTasksKeptPagesReadsForHost,
  markCloudEpicTasksNextDispatchResetsPages,
} from "@/stores/epics/cloud-epic-tasks-pages-store";
import { getConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";
import { isWorktreeChangedStreamCovered } from "@/lib/worktree/worktree-changed-coverage";

/**
 * Harness-catalog methods are carved out of every ACTIVE host-scope refetch.
 * Model catalogs are deliberately cache-only (`staleTime: Infinity`) and
 * command catalogs nearly so (finite 15-min staleTime) - see the header of
 * `hooks/harnesses/use-gui-harness-catalog.ts` for the refresh-point
 * rules. Active invalidation overrides staleTime. Recovery and transport
 * rebinds say nothing about catalog changes. Refetching every provider
 * can spawn enough CLI or SDK work to stall the host and trigger another
 * recovery.
 *
 * Marking catalog entries stale would defer the storm. TanStack
 * treats an invalidated query as stale regardless of `staleTime`, so
 * `refetchType: "none"` still sets `isInvalidated` and the next mount
 * refetches. The picker mounts `useGuiHarnessCatalog` with
 * `enabled: catalogActive` and a `listModels` observer per harness, so
 * marking entries stale moves the burst to the next picker open. Instead,
 * an errored or aged entry is ALWAYS due at an intent edge
 * (`harnessCatalogEntryNeedsRefresh`), so a catalog stranded by an outage
 * still recovers on the next picker open or harness selection - selectively,
 * one entry at a time. Keep manual refresh and app-load prefetch.
 * Provider config changes also leave these keys alone.
 */
const ACTIVE_REFETCH_EXEMPT_METHODS: ReadonlySet<string> = new Set([
  "agent.gui.listModels",
  "agent.gui.listCommands",
  // The toolbar owns eligibility refresh on selection, evidence or interaction.
  "epic.index.canExportSelection",
]);

/**
 * The cloud epic-tasks history is the second carve-out, and it is a
 * documented invariant rather than a tuning choice: the list is
 * manual-refresh-only (`staleTime: Infinity`) and holds optimistically
 * inserted local-first epics that a cloud `listTasks` response does not carry
 * yet, so force-refetching it DROPS epics the user just created
 * (`cloud-query-keys.ts`). Exempt it from both active sweeps, availability
 * recovery and key rotation. Repointing targets one exact status key
 * directly through `useHostStatusReprobeOnRepoint` and bypasses this port.
 */
export function isActiveRefetchExempt(query: Query): boolean {
  if (isCloudEpicTasksQueryKey(query.queryKey)) return true;
  const method = query.queryKey[2];
  return (
    typeof method === "string" && ACTIVE_REFETCH_EXEMPT_METHODS.has(method)
  );
}

/**
 * Successful base-listing and single-path activity reads on a replay-covered
 * host get their reconnect answer from the stream. A generic host recovery
 * sweep can run before replay finishes; force-refetching here would erase the
 * zero-read unchanged-resume case. A root/path frame still invalidates these
 * reads. Failed reads and reads on older or uncovered hosts keep recovery.
 */
function isReplayCoveredWorktreeParams(params: unknown): boolean {
  if (params === null || typeof params !== "object") return false;
  if (
    !("activityPaths" in params) ||
    !("limit" in params) ||
    params.limit !== null ||
    !("includeActivity" in params) ||
    !("forceRefresh" in params) ||
    params.forceRefresh !== false
  ) {
    return false;
  }
  if (params.activityPaths === null) return params.includeActivity === false;
  return (
    Array.isArray(params.activityPaths) &&
    params.activityPaths.length === 1 &&
    params.includeActivity === true &&
    "cursor" in params &&
    params.cursor === null
  );
}

function isReplayCoveredWorktreeRead(query: Query): boolean {
  if (query.queryKey[2] !== "worktree.listAllForHost") return false;
  // Replay only replaces the uncertainty about a previously successful row.
  // A failed or pending read still needs the recovery sweep to unstrand it.
  if (query.state.status !== "success" || query.state.fetchFailureCount > 0) {
    return false;
  }
  const hostId = query.queryKey[1];
  return (
    typeof hostId === "string" &&
    isWorktreeChangedStreamCovered(hostId) &&
    isReplayCoveredWorktreeParams(query.queryKey[3])
  );
}

/**
 * A read whose current attempt is still in flight and has not failed.
 * TanStack resets `fetchFailureCount` when a fetch starts and raises it when
 * an attempt fails, so a read parked in retry backoff - still `"fetching"` -
 * reads a count above zero and is not one of these.
 */
export function attemptInFlightHasNotFailed(query: Query): boolean {
  return (
    query.state.fetchStatus === "fetching" &&
    query.state.fetchFailureCount === 0
  );
}

/**
 * Whether a recovery sweep of `kind` cancels and re-issues `query`.
 *
 * Never a read whose current attempt is still in flight and has not failed.
 * Reissuing healthy requests wastes work and adds load to a host that
 * may already be behind. Left alone,
 * such a read either answers or fails - at its own timeout, or when its
 * transport drops, since both unary transports reject an in-flight request at
 * the drop - and once it has failed, a sweep reaches it. A read parked in
 * retry backoff has already failed, so it still qualifies, and the cancel in
 * the sweep exists for exactly that read.
 *
 * Past that, the kind decides:
 * - `"stall"`: the socket survived, so the process answering is the one that
 *   answered before. Only a read that failed is stranded: status `error`, or
 *   a failed attempt in its current fetch.
 * - `"reconnect"`: every settled or failed read, because the host may have
 *   restarted and a settled read may describe a process that is gone.
 */
function recoverySweepReaches(
  query: Query,
  kind: AvailabilityRecoveryKind,
): boolean {
  if (attemptInFlightHasNotFailed(query)) return false;
  return (
    kind === "reconnect" ||
    query.state.status === "error" ||
    query.state.fetchFailureCount > 0
  );
}

/**
 * Adapts the app's `QueryClient` to the `IHostQueryInvalidator` port.
 *
 * Host-scoped queries use the key layout `["host", hostId, method, params]`,
 * so invalidating at `["host", hostId]` covers every cached entry tied to
 * that host. Passing `null` targets the `["host"]` root which drops all
 * host-scoped entries - used for an auth identity transition, which
 * invalidates work on every host this client serves rather than on a
 * privileged one.
 *
 * `HostClient` calls this on an auth identity transition, on availability
 * recovery and on an unannounced host-scope sweep. An identity
 * transition marks stale WITHOUT refetching, because the request context may
 * already be gone. Availability recovery skips successful replay-covered
 * worktree reads; a public-key rotation cannot trust the former host's replay
 * coverage, so it re-asks them. Both retain the cache-only carve-outs in
 * `isActiveRefetchExempt`.
 */
export function createHostQueryInvalidator(
  client: QueryClient,
): IHostQueryInvalidator {
  return {
    cancelHostScope: (hostId) =>
      client.cancelQueries({ queryKey: queryKeys.hostScope(hostId) }),
    invalidateHostScope: (hostId, options) => {
      getConditionPollEpisodeCoordinator(client).resetHostScope(hostId);
      const queryKey = queryKeys.hostScope(hostId);
      if (options.refetchActive) {
        // Freeze the recovery sweep at the instant the signal arrives. The
        // cancel below is async; reusing only the broad host predicate after
        // that await would also invalidate queries mounted in the meantime,
        // even though they were never stranded by this recovery episode.
        const inScope = client
          .getQueryCache()
          .findAll({ queryKey })
          .filter(
            (query) =>
              !isActiveRefetchExempt(query) &&
              (options.ignoreWorktreeReplayCoverage === true ||
                !isReplayCoveredWorktreeRead(query)),
          );
        const affectedQueries = new Set(
          inScope.filter((query) =>
            options.ignoreWorktreeReplayCoverage === true &&
            query.queryKey[2] === "worktree.listAllForHost"
              ? true
              : recoverySweepReaches(query, options.recovery),
          ),
        );
        // Log once per sweep at info. Counting per-client debug messages
        // would multiply the count by the number of live clients.
        // `recovery` and `inFlight` say which edge fired and how many reads
        // the sweep left to answer on their own: without them the line
        // cannot tell a reconnect's sweep from a stall's.
        appLogger.info("[stream] host-scope sweep", {
          hostId: hostId ?? "all",
          recovery: options.recovery,
          refetching: affectedQueries.size,
          inFlight: inScope.filter(
            (query) =>
              attemptInFlightHasNotFailed(query) && !affectedQueries.has(query),
          ).length,
        });
        const predicate = (query: Query): boolean => affectedQueries.has(query);
        // A query waiting in TanStack's retry backoff is still `fetchStatus:
        // "fetching"`. Invalidating it alone only marks it stale; it does not
        // interrupt the sleep or start a recovery request. Cancel the affected
        // active work first, then invalidate so availability recovery produces
        // an immediate refetch instead of requiring a remount or waiting for
        // the old retry timer. The carve-outs remain excluded from BOTH passes,
        // preserving their cache-only refresh doctrine.
        void (async (): Promise<void> => {
          await client.cancelQueries({ queryKey, predicate });
          await client.invalidateQueries({ queryKey, predicate });
        })();
        return;
      }
      endCloudEpicTasksKeptPagesReadsForHost(hostId);
      for (const query of client.getQueryCache().findAll({ queryKey })) {
        const identity = cloudEpicTasksPageIdentityFromQueryKey(query.queryKey);
        if (identity !== null) {
          markCloudEpicTasksNextDispatchResetsPages(identity);
        }
      }
      void client.cancelQueries({ queryKey });
      void client.invalidateQueries({ queryKey, refetchType: "none" });
    },
  };
}
