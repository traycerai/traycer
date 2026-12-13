import {
  committedPinForRefresh,
  protectPinForRefresh,
  unansweredLoss,
} from "@/lib/epics/open-task-pin-reading";
import {
  TASK_CONTEXT_TITLE_STALE_TIME_MS,
  foundForTask,
  isTaskContextsResponse,
} from "@/lib/epics/host-task-reads";
import { isWaitingForTaskRetry } from "@/lib/epics/open-task-read-backoff";
import {
  taskLossFor,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import { taskContextSourceIsCurrent } from "@traycer-clients/shared/host-transport/task-context-source";
import {
  OPEN_TASK_READ_TAG,
  singleTaskContextId,
} from "@/lib/query-keys/host-query-keys";
import type { Query, QueryClient } from "@tanstack/react-query";
import type { IHostQueryInvalidator } from "@traycer-clients/shared/host-client/host-client";
import type { AvailabilityRecoveryKind } from "@traycer-clients/shared/host-transport/availability-recovery-kind";
import { appLogger } from "@/lib/logger";
import { isCloudEpicTasksQueryKey, queryKeys } from "@/lib/query-keys";
import { getConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";
import { isWorktreeChangedStreamCovered } from "@/lib/worktree/worktree-changed-coverage";

/**
 * Harness-catalog methods are carved out of every ACTIVE host-scope refetch.
 * Model catalogs are deliberately cache-only (`staleTime: Infinity`) and
 * command catalogs nearly so (finite 15-min staleTime) - see the header of
 * `hooks/harnesses/use-gui-harness-catalog.ts` for the refresh-point
 * doctrine - but `invalidateQueries` with an active refetch beats any
 * staleTime, so a host-scope invalidation was an undocumented refresh point
 * that bypassed the doctrine. On availability recovery that meant every
 * always-mounted catalog observer re-probed at once - each a provider
 * CLI/SDK spawn on the host - feeding the stall -> stream-flap ->
 * recovery-sweep loop a slow machine cannot exit (traycer#912). A recovered
 * stream - or a same-host transport rebind, which a storm also produces -
 * is not evidence the catalog changed, so a recovery sweep leaves these
 * entries ENTIRELY UNTOUCHED - not refetched, and not marked stale either.
 *
 * Marking them would defer the storm rather than prevent it: TanStack
 * treats an invalidated query as stale regardless of `staleTime`, so
 * `refetchType: "none"` still sets `isInvalidated` and the next mount
 * refetches. The picker mounts `useGuiHarnessCatalog` with
 * `enabled: catalogActive` and one enabled `listModels` observer per
 * harness, so the first picker/palette open after any recovery sweep would
 * re-probe EVERY harness at once - the same CLI/SDK spawn burst, moved from
 * the sweep to the next user interaction, and worse for being attributed to
 * the click. Leaving the entries alone keeps recovery out of the refresh
 * doctrine entirely and lets the existing per-entry intent guard decide:
 * an errored or aged entry is ALWAYS due at an intent edge
 * (`harnessCatalogEntryNeedsRefresh`), so a catalog stranded by an outage
 * still recovers on the next picker open or harness selection - selectively,
 * one entry at a time, instead of all of them. The manual refresh button and
 * the app-load prefetch remain as before. Provider-config changes
 * deliberately do not invalidate these keys either
 * (`hooks/providers/invalidations.ts`) - the catalogs have no automatic
 * refresh path by design, and this carve-out closes the one that slipped
 * through.
 */
const ACTIVE_REFETCH_EXEMPT_METHODS: ReadonlySet<string> = new Set([
  "agent.gui.listModels",
  "agent.gui.listCommands",
]);

/**
 * The cloud epic-tasks history is the second carve-out, and it is a
 * documented invariant rather than a tuning choice: the list is
 * manual-refresh-only (`staleTime: Infinity`) and holds optimistically
 * inserted local-first epics that a cloud `listTasks` response does not carry
 * yet, so force-refetching it DROPS epics the user just created
 * (`cloud-query-keys.ts`). The invariant was once enforced at exactly one call
 * site (`use-workspace-folder-actions`), while the broadest sweep of all -
 * `HostClient.bind()`, which force-refetched the entire new host scope on
 * every host switch - ignored it. That sweep is gone: P4.2 deleted the slot.
 * TWO broad `refetchActive` sweeps reach this port now - availability
 * recovery, and the R-1 key-rotation sweep that replaced `bind()`'s
 * rebuilt-host guarantee - and enforcing the invariant here covers both,
 * which is more than the sweep it replaced ever did.
 *
 * A host becoming EFFECTIVE still sweeps nothing through this port, and the
 * exception is worth naming so a reader does not go looking for it: the
 * re-point re-probe (`useHostStatusReprobeOnRepoint`) invalidates ONE exact
 * key straight against the query client. It never enters this port, so it
 * cannot reach the carve-outs - and has no need to, being a single entry
 * rather than a scope. The list still refreshes through its own lifecycle and
 * its own manual refresh.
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
 * A stream reconnect can leave the unary session that answered a presentation
 * read untouched. Only an affirmative answer from that same live process can
 * stand. Missing evidence (including remote replies) keeps the normal sweep.
 * Existence checks, access losses, errors and explicit invalidations never
 * take this path.
 */
function hasCurrentOpenTaskAnswer(query: Query): boolean {
  const key = query.queryKey;
  if (key[5] !== OPEN_TASK_READ_TAG) return false;
  const hostId = key[1];
  const { data, status, isInvalidated, fetchStatus, fetchFailureCount } =
    query.state;
  if (
    typeof hostId !== "string" ||
    status !== "success" ||
    isInvalidated ||
    query.isStaleByTime(TASK_CONTEXT_TITLE_STALE_TIME_MS) ||
    fetchStatus !== "idle" ||
    fetchFailureCount !== 0 ||
    !isTaskContextsResponse(data) ||
    !taskContextSourceIsCurrent(data, hostId)
  )
    return false;
  const taskId = singleTaskContextId(key);
  const userId = key[4];
  return (
    taskId !== null &&
    typeof userId === "string" &&
    Object.keys(data.tasks).length === 1 &&
    foundForTask(data.tasks[taskId], taskId) &&
    unansweredLoss(
      data,
      taskLossFor(useTaskLossRegister.getState(), userId, hostId, taskId),
    ) === null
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
    query.state.fetchFailureCount === 0 &&
    !isWaitingForTaskRetry(query.queryKey)
  );
}

/**
 * Whether a recovery sweep of `kind` cancels and re-issues `query`.
 *
 * Never a read whose current attempt is still in flight and has not failed.
 * Cancelling one threw its work away, and the same sweep re-issued it at once
 * into a host that was already behind: during the incident behind this rule
 * the renderer logged a sweep with `refetching: 140` every 10 s. Left alone,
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
 * - Either reconnect: every remaining settled or failed read, because the host may have
 *   restarted and a settled read may describe a process that is gone.
 */
function recoverySweepReaches(
  query: Query,
  kind: AvailabilityRecoveryKind,
): boolean {
  if (attemptInFlightHasNotFailed(query)) return false;
  return (
    kind !== "stall" ||
    query.state.status === "error" ||
    query.state.fetchFailureCount > 0 ||
    isWaitingForTaskRetry(query.queryKey)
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
 * recovery, and on an unannounced host-scope sweep. Bind/unbind is not in
 * that list any more - it went with the active slot (P4.2). An identity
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
                (!isReplayCoveredWorktreeRead(query) &&
                  (options.recovery !== "unrelated-stream-reconnect" ||
                    !hasCurrentOpenTaskAnswer(query)))),
          );
        const affectedQueries = new Set<Query>();
        // Cancellation settles before recovery replaces a read in backoff.
        // Carry the other computer's acknowledgment only for that read.
        const pins = new Map<Query, boolean>();
        for (const query of inScope) {
          const replay =
            options.ignoreWorktreeReplayCoverage === true &&
            query.queryKey[2] === "worktree.listAllForHost";
          if (!replay && !recoverySweepReaches(query, options.recovery))
            continue;
          affectedQueries.add(query);
          if (query.queryKey[5] !== OPEN_TASK_READ_TAG) continue;
          const pin = committedPinForRefresh(query.queryKey);
          if (pin !== undefined) pins.set(query, pin);
        }
        // The one line that counts SWEEPS. The per-stream-client recovery
        // wiring logs at debug, once per client, which over-reported the
        // sweep count by the number of live stream clients in the window -
        // that reading is what turned two sweeps a minute into a reported
        // "1056 refetch storms a day" in the 2026-09-03 field investigation.
        // A sweep is worth an info line; a wiring reporting one is not.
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
          const recovery = client.invalidateQueries({ queryKey, predicate });
          for (const [query, pin] of pins) protectPinForRefresh(query, pin);
          await recovery;
        })();
        return;
      }
      void client.cancelQueries({ queryKey });
      void client.invalidateQueries({ queryKey, refetchType: "none" });
    },
  };
}
