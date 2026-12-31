import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  notifyManager,
  QueriesObserver,
  queryOptions,
  useQueries,
  useQueryClient,
  type QueryObserverOptions,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { EnvironmentStatusResponseV12 } from "@traycer/protocol/host/environment-schemas";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { localRowCohort } from "@/components/settings/environment/local-row-cohort";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { useEnvironmentStatusLifecycle } from "./use-environment-status-lifecycle";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import {
  environmentStatusMoveRunning,
  stampHostRpcMethod,
} from "@/lib/host-rpc-policy/host-method-policy-table";
import { getConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { movesQueryState } from "@/lib/query/subscribe-to-query-family";
import { queryKeys } from "@/lib/query-keys";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";

const METHOD = "environment.status";
const EMPTY_PARAMS = {};

// Reopening a reader can use the held answer. Owner and placement changes
// replace it immediately through the shared lifecycle.
const STATUS_STALE_MS = 5 * 60_000;

type StatusAnswer = ResponseOfMethod<HostRpcRegistry, typeof METHOD>;

/**
 * Also polled after `done` until the Local row turns over: the host records `done`
 * before the planes flip. Personal computers only: a team's answers `done` with
 * local planes as its ordinary state.
 */
function movePollWanted(status: StatusAnswer | undefined): boolean {
  if (status === undefined) return false;
  return (
    environmentStatusMoveRunning(status) ||
    (status.move?.state === "done" &&
      status.principal?.kind === "personal" &&
      localRowCohort(status).kind === "local")
  );
}

interface StatusHost {
  readonly hostId: string;
  readonly connectable: boolean;
}

/**
 * `environment.status` for each host in `hosts`, one Query per host
 * through that host's own requester. The key is the one
 * `useHostQuery` files the same read under, so a page that polls one host's
 * status (the Personal frame, the Overview) keeps that host's row current
 * here, and this read never duplicates it.
 *
 * A computer is polled, on the status policy's own lanes, only while its
 * cached status says its move is running or its Local row is still standing
 * after the move is done; a computer at rest is read once.
 */
function useStatusQueryInputs(hosts: ReadonlyArray<StatusHost>) {
  useEnvironmentStatusLifecycle(hosts.map((host) => host.hostId));
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const coordinator = getConditionPollEpisodeCoordinator(queryClient);
  const cache = queryClient.getQueryCache();
  const inputs = useMemo(
    () =>
      hosts.map(({ hostId, connectable }) => {
        const queryKey = queryKeys.hostMethod<HostRpcRegistry, typeof METHOD>(
          hostId,
          METHOD,
          EMPTY_PARAMS,
        );
        const { queryHash } = queryClient.defaultQueryOptions({ queryKey });
        return { hostId, connectable, queryKey, queryHash };
      }),
    [hosts, queryClient],
  );
  const subscribe = useCallback(
    (onChange: () => void) => {
      const hashes = new Set(inputs.map(({ queryHash }) => queryHash));
      const notify = notifyManager.batchCalls(onChange);
      return cache.subscribe((event) => {
        if (movesQueryState(event) && hashes.has(event.query.queryHash))
          notify();
      });
    },
    [cache, inputs],
  );
  // The binding and host list can stay fixed throughout a move. Track just
  // the poll decision per host so unrelated cache changes don't redraw rows.
  const read = () =>
    inputs
      .map(({ queryHash }) =>
        movePollWanted(cache.get<StatusAnswer>(queryHash)?.state.data)
          ? "1"
          : "0",
      )
      .join("");
  const polling = useSyncExternalStore(subscribe, read, read);
  return useMemo(
    () =>
      inputs.map(({ hostId, connectable, queryKey }, index) => ({
        hostId,
        binding,
        enabled: connectable && binding !== null,
        queryKey,
        polling:
          polling[index] === "1"
            ? coordinator.pollOptionsFor(METHOD, true)
            : {},
      })),
    [inputs, binding, polling, coordinator],
  );
}

/**
 * Each host's status, and which hosts' last read failed. Map entries are
 * `null` until a host answers, and for a host that cannot (`connectable`
 * false is never dialled).
 */
export function useRegisteredHostEnvironmentStatuses(
  hosts: ReadonlyArray<StatusHost>,
): {
  readonly statuses: ReadonlyMap<string, EnvironmentStatusResponseV12 | null>;
  readonly failedHostIds: ReadonlySet<string>;
} {
  const queries = useStatusQueryInputs(hosts).map(
    ({ binding, enabled, hostId, polling }) => ({
      ...environmentStatusQueryOptions(binding, hostId, enabled),
      ...polling,
    }),
  );
  const combine = useCallback(
    (
      results: Array<
        UseQueryResult<EnvironmentStatusResponseV12, HostRpcError>
      >,
    ) => {
      const statuses = new Map<string, EnvironmentStatusResponseV12 | null>();
      const failedHostIds = new Set<string>();
      hosts.forEach(({ hostId }, index) => {
        const result = results[index];
        statuses.set(hostId, result.data ?? null);
        // Asking again puts a read with no answer back to "pending". The host
        // stays failed until it answers, so its row and the pick on it hold.
        if (
          result.isLoadingError ||
          (result.isPending && result.errorUpdateCount > 0)
        ) {
          failedHostIds.add(hostId);
        }
      });
      return { statuses, failedHostIds };
    },
    [hosts],
  );
  return useQueries({ queries, combine });
}

function answerScope(viewerId: string, hosts: readonly StatusHost[]) {
  return {
    viewerId,
    rows: hosts.map(({ hostId, connectable }) => ({ hostId, connectable })),
  };
}

/**
 * The answers alone, for a reader that draws nothing from a failed read. A
 * host asked again after a failure moves between "failed" and "pending" with
 * no answer in either, so the map keeps its identity until an answer or the
 * list of hosts changes, and its readers do not render.
 */
export function useRegisteredHostEnvironmentAnswers(
  hosts: ReadonlyArray<StatusHost>,
): ReadonlyMap<string, EnvironmentStatusResponseV12 | null> {
  const queryClient = useQueryClient();
  const viewerId = useCloudChatViewerId();
  // The picker also rebuilds its rows for labels and reachability. Only these
  // ordered fields configure the observer. Keep listening for new directory
  // and placement evidence even while the rows stay equal.
  const { rows } = useStableValue(
    answerScope(viewerId, hosts),
    (held, next) =>
      held.viewerId === next.viewerId &&
      held.rows.length === next.rows.length &&
      held.rows.every(
        ({ hostId, connectable }, index) =>
          hostId === next.rows[index]?.hostId &&
          connectable === next.rows[index]?.connectable,
      ),
  );
  const inputs = useStatusQueryInputs(rows);
  const defaultedQueries = useMemo(
    () =>
      inputs.map(({ binding, enabled, hostId, polling, queryKey }) => {
        const observerOptions: QueryObserverOptions = {
          queryKey,
          queryFn: environmentStatusQueryFn(binding, hostId),
          meta: stampHostRpcMethod(undefined, METHOD),
          enabled,
          staleTime: STATUS_STALE_MS,
          refetchOnWindowFocus: false,
          ...polling,
        };
        const defaulted = queryClient.defaultQueryOptions(observerOptions);
        defaulted._optimisticResults = "optimistic";
        return defaulted;
      }),
    [inputs, queryClient],
  );
  // Plain answers by host, which the query library keeps while each is equal.
  // Reading any other field would wake the reader when that field moves.
  const combine = useCallback(
    (results: ReadonlyArray<UseQueryResult>) =>
      Object.fromEntries(
        rows.map(({ hostId }, index) => [
          hostId,
          (results[index]?.data as EnvironmentStatusResponseV12 | undefined) ??
            null,
        ]),
      ),
    [rows],
  );
  // Subscribe to the combined answers rather than `useQueries`'s raw result
  // array, whose identity changes on error retries even when answers stay equal.
  const [observer] = useState(
    () =>
      new QueriesObserver<
        Readonly<Record<string, EnvironmentStatusResponseV12 | null>>
      >(queryClient, defaultedQueries, { combine }),
  );
  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      observer.subscribe(notifyManager.batchCalls(onStoreChange)),
    [observer],
  );
  const getSnapshot = useCallback(() => {
    const [, getCombined, track] = observer.getOptimisticResult(
      defaultedQueries,
      combine,
    );
    return getCombined(track());
  }, [observer, defaultedQueries, combine]);
  const answers = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  useEffect(() => {
    observer.setQueries(defaultedQueries, { combine });
  }, [observer, defaultedQueries, combine]);
  return useMemo(() => new Map(Object.entries(answers)), [answers]);
}

function environmentStatusQueryFn(
  binding: Pick<HostRuntimeBinding<HostRpcRegistry>, "hostClient"> | null,
  hostId: string,
) {
  return ({
    signal,
  }: {
    readonly signal: AbortSignal;
  }): Promise<EnvironmentStatusResponseV12> =>
    withHostQueryErrorBoundary(METHOD, async () => {
      const client = resolveNamedHostClient(binding, hostId);
      if (client === null) throw hostClientUnavailableError(METHOD);
      return client.requestWithSignal(METHOD, EMPTY_PARAMS, signal);
    });
}

/**
 * One host's `environment.status` read through that host's own requester,
 * unpolled, under the key `useHostQuery` files it. Shared with the binding
 * producers (`use-host-environment-bindings-query.ts`), which ask a host's
 * status before its binding.
 */
export function environmentStatusQueryOptions(
  binding: Pick<HostRuntimeBinding<HostRpcRegistry>, "hostClient"> | null,
  hostId: string,
  enabled: boolean,
) {
  // `binding` only resolves the requester, whose host the key already
  // names; adding it would refetch on binding identity drift alone.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps
  return queryOptions<EnvironmentStatusResponseV12, HostRpcError>({
    queryKey: queryKeys.hostMethod<HostRpcRegistry, typeof METHOD>(
      hostId,
      METHOD,
      EMPTY_PARAMS,
    ),
    queryFn: environmentStatusQueryFn(binding, hostId),
    meta: stampHostRpcMethod(undefined, METHOD),
    enabled,
    staleTime: STATUS_STALE_MS,
    refetchOnWindowFocus: false,
  });
}
