import { useCallback } from "react";
import {
  queryOptions,
  useQueries,
  useQueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { EnvironmentStatusResponseV12 } from "@traycer/protocol/host/environment-schemas";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { localRowCohort } from "@/components/settings/environment/local-row-cohort";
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

/**
 * `environment.status` for each host in `hostIds`, one Query per host
 * through that host's own requester, unpolled. The key is the one
 * `useHostQuery` files the same read under, so a page that polls one host's
 * status (the Personal frame, the Overview) keeps that host's row current
 * here, and this read never duplicates it.
 *
 * A computer is polled, on the status policy's own lanes, only while its
 * cached status says its move is running or its Local row is still standing
 * after the move is done; a computer at rest is read once.
 *
 * Map entries are `null` until a host answers, and for a host that cannot
 * (`connectable` false is never dialled).
 */
export function useRegisteredHostEnvironmentStatuses(
  hosts: ReadonlyArray<{
    readonly hostId: string;
    readonly connectable: boolean;
    /** A read-only report cannot use a held answer after a failed or disabled read. */
    readonly requireCurrent?: boolean;
  }>,
): ReadonlyMap<string, EnvironmentStatusResponseV12 | null> {
  useEnvironmentStatusLifecycle(hosts.map((host) => host.hostId));
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const coordinator = getConditionPollEpisodeCoordinator(queryClient);
  const combine = useCallback(
    (
      results: Array<
        UseQueryResult<EnvironmentStatusResponseV12, HostRpcError>
      >,
    ): ReadonlyMap<string, EnvironmentStatusResponseV12 | null> =>
      new Map(
        results.map((result, index) => [
          hosts[index]?.hostId ?? "",
          hosts[index]?.requireCurrent &&
          (!result.isEnabled ||
            !result.isSuccess ||
            result.isFetching ||
            !result.isFetchedAfterMount)
            ? null
            : (result.data ?? null),
        ]),
      ),
    [hosts],
  );
  return useQueries({
    queries: hosts.map((host) => {
      const options = environmentStatusQueryOptions(
        binding,
        host.hostId,
        host.connectable && binding !== null,
      );
      if (host.requireCurrent)
        return { ...options, refetchOnMount: "always" as const };
      const key: QueryKey = options.queryKey;
      const cached = queryClient.getQueryData<StatusAnswer>(key);
      const polling = movePollWanted(cached)
        ? coordinator.pollOptionsFor(METHOD, true)
        : {};
      return { ...options, ...polling };
    }),
    combine,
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
    queryFn: ({ signal }): Promise<EnvironmentStatusResponseV12> =>
      withHostQueryErrorBoundary(METHOD, async () => {
        const client = resolveNamedHostClient(binding, hostId);
        if (client === null) throw hostClientUnavailableError(METHOD);
        return client.requestWithSignal(METHOD, EMPTY_PARAMS, signal);
      }),
    meta: stampHostRpcMethod(undefined, METHOD),
    enabled,
    staleTime: STATUS_STALE_MS,
    refetchOnWindowFocus: false,
  });
}
