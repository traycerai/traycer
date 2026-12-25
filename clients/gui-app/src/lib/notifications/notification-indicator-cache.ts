import type { Query, QueryClient, QueryFilters } from "@tanstack/react-query";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  hostNotificationsIndicatorState,
  hostNotificationsTaskIndicatorChatsV10,
  type HostNotificationsEntityRef,
} from "@traycer/protocol/host/notifications/contracts";
import { notificationsQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

/** The reads of a host's notification rows that light an indicator. */
type IndicatorReadMethod =
  | "host.notifications.indicatorState"
  | "host.notifications.taskIndicatorChats";

export interface NotificationIndicatorReadCanceller {
  cancelActiveRead<Method extends IndicatorReadMethod>(
    method: Method,
    params: RequestOfMethod<HostRpcRegistry, Method>,
  ): void;
}

/**
 * Re-asks every read of `hostId`'s notification rows that lights an
 * indicator: the per-chat and per-epic indicators, and which chats of a task
 * light one (`taskIndicatorChats`), which change with the same rows.
 */
export function invalidateNotificationIndicators(
  queryClient: QueryClient,
  hostId: string,
  canceller: NotificationIndicatorReadCanceller | null,
): void {
  invalidateMatchingNotificationIndicators(
    queryClient,
    {
      queryKey: notificationsQueryKeys.indicatorScope(hostId),
    },
    canceller,
  );
  invalidateMatchingNotificationIndicators(
    queryClient,
    {
      queryKey: notificationsQueryKeys.taskIndicatorChatsScope(hostId),
    },
    canceller,
  );
}

export function invalidateNotificationIndicatorsForEntities(
  queryClient: QueryClient,
  hostId: string,
  entities: ReadonlyArray<HostNotificationsEntityRef>,
  canceller: NotificationIndicatorReadCanceller | null,
): void {
  if (entities.length === 0) return;
  invalidateMatchingNotificationIndicators(
    queryClient,
    {
      queryKey: notificationsQueryKeys.indicatorScope(hostId),
      predicate: (query) =>
        entities.some((entity) =>
          notificationsQueryKeys.isIndicatorQueryForEntity(
            query.queryKey,
            entity,
          ),
        ),
    },
    canceller,
  );
  invalidateMatchingNotificationIndicators(
    queryClient,
    {
      queryKey: notificationsQueryKeys.taskIndicatorChatsScope(hostId),
      predicate: (query) =>
        entities.some((entity) =>
          notificationsQueryKeys.isTaskIndicatorChatsQueryForEntity(
            query.queryKey,
            entity,
          ),
        ),
    },
    canceller,
  );
}

function invalidateMatchingNotificationIndicators(
  queryClient: QueryClient,
  filters: QueryFilters,
  canceller: NotificationIndicatorReadCanceller | null,
): void {
  const fetchingQueries = queryClient
    .getQueryCache()
    .findAll(filters)
    .filter((query) => query.state.fetchStatus === "fetching");
  if (fetchingQueries.length === 0) {
    void queryClient.invalidateQueries(filters);
    return;
  }
  void queryClient
    .cancelQueries({
      predicate: (query) =>
        query.state.fetchStatus === "fetching" &&
        fetchingQueries.includes(query),
    })
    .then(() => {
      if (canceller !== null) {
        for (const query of fetchingQueries) {
          cancelActiveIndicatorRead(canceller, query.queryKey);
        }
      }
      return queryClient.invalidateQueries(filters);
    });
}

/**
 * Drops a host's cached indicator answers. A host that is no longer asked
 * must hold none: its last answer describes the moment it stopped being
 * asked, and would be folded as current the moment it is asked again.
 */
export function forgetNotificationIndicators(
  queryClient: QueryClient,
  hostId: string,
): void {
  queryClient.removeQueries({
    queryKey: notificationsQueryKeys.indicatorScope(hostId),
  });
}

/**
 * Re-asks every host whose cached answer is its whole origin (`complete`).
 * Such an answer replaces the cloud's count for that origin, so it holds only
 * while it is current: once the cloud snapshot changes, it would otherwise
 * mask the cloud rows that reached this client since. A partition answer
 * counts nothing over the cloud, so it is left alone.
 *
 * A read still in flight is fenced whatever it held before: its answer may
 * be a whole origin computed before the snapshot, first read or not. The
 * queries are chosen once, here, because cancelling reverts a first read to
 * no data, and the re-ask must still include it.
 */
export function invalidateCompleteNotificationIndicators(
  queryClient: QueryClient,
): void {
  const selected = new Set(
    queryClient.getQueryCache().findAll({
      predicate: (query) =>
        notificationsQueryKeys.isIndicatorQuery(query.queryKey) &&
        (query.state.fetchStatus === "fetching" ||
          (isRecord(query.state.data) && query.state.data.complete === true)),
    }),
  );
  if (selected.size === 0) return;
  invalidateMatchingNotificationIndicators(
    queryClient,
    { predicate: (query) => selected.has(query) },
    null,
  );
}

/** How long the cloud feed stays quiet before a snapshot burst re-asks the
 * hosts (`createCompleteNotificationIndicatorsReask`). */
export const COMPLETE_NOTIFICATION_INDICATORS_REASK_QUIET_MS = 300;

export interface CompleteNotificationIndicatorsReask {
  /** A cloud snapshot was accepted; re-ask once the feed goes quiet. */
  schedule(): void;
  dispose(): void;
}

/**
 * `invalidateCompleteNotificationIndicators` once per burst of cloud
 * snapshots, after the last of them. Re-asking on every snapshot cancels each
 * read the one before restarted, so under a burst a first read could never
 * settle. Whatever is still in flight, or holds a whole-origin answer, when
 * the burst ends is re-asked then, so no answer older than the last snapshot
 * survives it.
 */
export function createCompleteNotificationIndicatorsReask(
  queryClient: QueryClient,
  quietMs: number,
): CompleteNotificationIndicatorsReask {
  let cancelPending: (() => void) | null = null;
  return {
    schedule: () => {
      cancelPending?.();
      const handle = globalThis.setTimeout(() => {
        cancelPending = null;
        invalidateCompleteNotificationIndicators(queryClient);
      }, quietMs);
      cancelPending = () => globalThis.clearTimeout(handle);
    },
    dispose: () => {
      cancelPending?.();
      cancelPending = null;
    },
  };
}

/**
 * Marks which chats of a task light an indicator (`taskIndicatorChats`) stale
 * as soon as no reader holds the answer. Nothing polls it, and while nobody
 * reads it a change on its host may reach no invalidation (only the serving
 * host's feed invalidates), so the first reader after a gap asks again. A
 * reader that joins one already reading it reuses the answer. A read in
 * flight when the last reader leaves is cancelled and reverted before this
 * runs. One that had already answered can still land after it, and a new
 * reader can join it before it lands: that answer was asked before the gap,
 * so it is stale as it lands and a reader holding it then asks again.
 */
export function installTaskIndicatorChatsGapRule(
  queryClient: QueryClient,
): void {
  const cache = queryClient.getQueryCache();
  const landingAfterGap = new WeakSet<Query>();
  cache.subscribe((event) => {
    if (event.type !== "observerRemoved" && event.type !== "updated") return;
    const query = cache.get(event.query.queryHash);
    if (
      query === undefined ||
      !notificationsQueryKeys.isTaskIndicatorChatsQuery(query.queryKey)
    ) {
      return;
    }
    if (event.type === "observerRemoved") {
      if (query.getObserversCount() > 0) return;
      query.invalidate();
      if (query.state.fetchStatus === "fetching") landingAfterGap.add(query);
      return;
    }
    const { action } = event;
    if (action.type === "error" || action.type === "setState") {
      landingAfterGap.delete(query);
      return;
    }
    if (action.type !== "success" || action.manual === true) return;
    const askedBeforeGap = landingAfterGap.delete(query);
    if (!askedBeforeGap && query.getObserversCount() > 0) return;
    void queryClient.invalidateQueries({
      queryKey: query.queryKey,
      exact: true,
    });
  });
}

/**
 * Drops the indicator reads when the viewer, the serving host or the feed's
 * projection changes. Which chats of a task light an indicator is a fact of
 * one host's whole origin, so its key does not move with the serving host or
 * the projection: a read a mounted reader holds would be left on an entry no
 * later invalidation finds. The current viewer's are re-asked instead, and
 * every other one is dropped.
 */
export function clearNotificationIndicatorCaches(
  queryClient: QueryClient,
): void {
  const viewer = useAuthStore.getState().contextMetadata?.userId ?? null;
  const viewerIdentity =
    viewer === null ? null : notificationsQueryKeys.indicatorIdentity(viewer);
  const heldByViewer = (queryKey: readonly unknown[]): boolean =>
    notificationsQueryKeys.isTaskIndicatorChatsQuery(queryKey) &&
    queryKey.at(-1) === viewerIdentity;
  queryClient.removeQueries({
    predicate: (query) =>
      notificationsQueryKeys.isIndicatorQuery(query.queryKey) ||
      (notificationsQueryKeys.isTaskIndicatorChatsQuery(query.queryKey) &&
        !heldByViewer(query.queryKey)),
  });
  invalidateMatchingNotificationIndicators(
    queryClient,
    { predicate: (query) => heldByViewer(query.queryKey) },
    null,
  );
}

/**
 * Frees the host request a cancelled read was waiting on, named by the
 * request the read was issued with, whole. The coordinator keys an active
 * read by the request's every field, so a cancel names the same `home` and
 * `chatEpicIds` the read carried, or it misses that read.
 */
function cancelActiveIndicatorRead(
  canceller: NotificationIndicatorReadCanceller,
  queryKey: readonly unknown[],
): void {
  if (notificationsQueryKeys.isIndicatorQuery(queryKey)) {
    const parsed = hostNotificationsIndicatorState.requestSchema.safeParse(
      queryKey[3],
    );
    if (parsed.success) {
      canceller.cancelActiveRead(
        "host.notifications.indicatorState",
        parsed.data,
      );
    }
    return;
  }
  const parsed = hostNotificationsTaskIndicatorChatsV10.requestSchema.safeParse(
    queryKey[3],
  );
  if (parsed.success) {
    canceller.cancelActiveRead(
      "host.notifications.taskIndicatorChats",
      parsed.data,
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}
