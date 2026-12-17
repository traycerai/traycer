import { useCallback } from "react";
import {
  queryOptions,
  replaceEqualDeep,
  useQueries,
  useQueryClient,
  type QueryClient,
  type QueryFunctionContext,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import {
  toHostRpcError,
  type HostRpcError,
  type RequestOfMethod,
  type RequiredHostMethodVersion,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { queryKeys } from "@/lib/query-keys";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import {
  beginModelCatalogRead,
  shareModelCatalogResult,
} from "@/lib/query/model-catalog-evidence";
import {
  hostClientUnavailableError,
  withComputerNeeded,
  type HostQueryResult,
  type HostQueryTanstackOptions,
} from "@/hooks/host/use-host-query";
import {
  computerNeededError,
  isComputerNeeded,
} from "@/hooks/host/use-computer-needed";
import { useServedByCloud } from "@/lib/host/serving-decision";
import {
  useReactiveHostReadiness,
  type ReactiveHostReadiness,
} from "@/hooks/host/use-reactive-host-readiness";
import { useProvidersChangedHost } from "@/hooks/providers/use-providers-changed-host";
import { stampHostRpcMethod } from "@/lib/host-rpc-policy/host-method-policy-table";
import { getConditionPollEpisodeCoordinator } from "@/lib/query/condition-poll-episode-coordinator";
import { admitTaskContextsWrite } from "@/lib/cloud-epic-tasks-query/cache";

export interface HostRequestSpec<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
> {
  readonly method: Method;
  readonly params: RequestOfMethod<Registry, Method>;
  /**
   * This request's own cache identity, in place of the batch's
   * `cacheKeyIdentity`, for a request whose entry must not be shared with an
   * earlier one of the same params.
   */
  readonly cacheKeyIdentity?: string | ReadonlyArray<string>;
  /** Operation identity outside method scope, still cancelled by host scope. */
  readonly operationScope?: ReadonlyArray<string>;
  /** Local scheduling identity for an allowlisted operation-scoped read. */
  readonly copyReadRetryId?: string;
  /** Guards the transport's dispatch and any resend after query preflight. */
  readonly dispatchSignal?: AbortSignal;
}

export interface UseHostQueriesOptions<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
> {
  readonly client: HostRequester<Registry> | null;
  readonly requests: ReadonlyArray<HostRequestSpec<Registry, Method>>;
  /**
   * Extra cache identity which is not sent to the host. Batched callers use
   * this for renderer-local dimensions such as the authenticated user.
   */
  readonly cacheKeyIdentity: string | undefined;
  readonly options: HostQueryTanstackOptions<
    Method,
    ResponseOfMethod<Registry, Method>
  > | null;
  /**
   * Same role as `UseHostQueryWithResponseMapOptions.preflight`: runs inside
   * each request's queryFn immediately before it goes out, and a throw
   * refuses that dispatch as a `HostRpcError` with nothing sent.
   */
  readonly preflight?: () => void;
  /**
   * See `UseHostQueriesWithResponseMapOptions.requiredHostMethodVersion`.
   *
   * Declared on the PUBLIC option shape as well as on the implementation's,
   * because these are the types the overloads actually accept - adding it only
   * where the option is read left every caller of `useHostQueries` unable to
   * pass it, which vitest cannot see and the compile rejects. Inherited by
   * `UseHostQueriesWithCombineOptions`, so both overloads are covered here.
   */
  readonly requiredHostMethodVersion?: (
    request: HostRequestSpec<Registry, Method>,
  ) => RequiredHostMethodVersion | null;
  /**
   * The method's declared response allowance, as on `useHostQuery`: every
   * request in the batch is dispatched with it. HostClient refuses a value
   * the scheduling policy does not declare; omitted keeps the ordinary
   * transport response deadline.
   */
  readonly responseTimeoutMs?: number;
}

export interface UseHostQueriesWithCombineOptions<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
  TCombinedResult,
> extends UseHostQueriesOptions<Registry, Method> {
  readonly combine: (
    results: Array<HostQueryResult<ResponseOfMethod<Registry, Method>>>,
  ) => TCombinedResult;
}

export function useHostQueries<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
  TCombinedResult,
>(
  args: UseHostQueriesWithCombineOptions<Registry, Method, TCombinedResult>,
): TCombinedResult;

export function useHostQueries<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
>(
  args: UseHostQueriesOptions<Registry, Method>,
): Array<HostQueryResult<ResponseOfMethod<Registry, Method>>>;

export function useHostQueries<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
>(args: UseHostQueriesOptions<Registry, Method>): unknown {
  return useHostQueriesWithResponseMap<
    Registry,
    Method,
    ResponseOfMethod<Registry, Method>
  >({
    ...args,
    mapResponse: (mapArgs) => mapArgs.response,
  });
}

export interface UseHostQueriesWithResponseMapOptions<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
  TData,
> {
  readonly client: HostRequester<Registry> | null;
  readonly requests: ReadonlyArray<HostRequestSpec<Registry, Method>>;
  readonly cacheKeyIdentity: string | undefined;
  readonly options: HostQueryTanstackOptions<Method, TData> | null;
  /** See `UseHostQueriesOptions.preflight`. */
  readonly preflight?: () => void;
  /**
   * A version floor each request in this batch must clear, enforced against
   * the handshake of the connection carrying the frame - the read-side twin of
   * `UseHostMutationOptions.requiredHostMethodVersion`, and there for the same
   * reason: a capability read at render describes a host PROCESS that can be
   * replaced before the frame is written.
   *
   * Worth having on a READ even though a read destroys nothing, because of
   * what the failure looks like on each side. A stripped partition selector
   * answers 200 with facts about rows the caller was never shown, and the
   * query caches that as truth; a refusal leaves the last good data in place
   * and retries. Stale-but-correct is the better of the two, which is the
   * whole argument for spending a floor here.
   *
   * Returning `null` dispatches with no floor, so an unselected request pays
   * nothing.
   */
  readonly requiredHostMethodVersion?: (
    request: HostRequestSpec<Registry, Method>,
  ) => RequiredHostMethodVersion | null;
  /** See `UseHostQueriesOptions.responseTimeoutMs`. */
  readonly responseTimeoutMs?: number;
  /**
   * Same role as `UseHostQueryWithResponseMapOptions.mapResponse` in
   * `use-host-query.ts` (see that doc comment), applied per-request here -
   * each request in the batch gets its own `queryKey` passed to this
   * function, so an accumulator reading `queryClient.getQueryData(queryKey)`
   * targets the right slot for that specific request.
   */
  readonly mapResponse: (args: {
    readonly response: ResponseOfMethod<Registry, Method>;
    readonly queryClient: QueryClient;
    readonly queryKey: QueryKey;
  }) => TData;
}

export interface UseHostQueriesWithResponseMapAndCombineOptions<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
  TData,
  TCombinedResult,
> extends UseHostQueriesWithResponseMapOptions<Registry, Method, TData> {
  readonly combine: (results: Array<HostQueryResult<TData>>) => TCombinedResult;
}

/**
 * `useHostQueries` generalized with a caller-supplied response-to-cache
 * transform, mirroring `useHostQueryWithResponseMap`'s singular counterpart.
 */
export function useHostQueriesWithResponseMap<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
  TData,
  TCombinedResult,
>(
  args: UseHostQueriesWithResponseMapAndCombineOptions<
    Registry,
    Method,
    TData,
    TCombinedResult
  >,
): TCombinedResult;

export function useHostQueriesWithResponseMap<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
  TData,
>(
  args: UseHostQueriesWithResponseMapOptions<Registry, Method, TData>,
): Array<HostQueryResult<TData>>;

export function useHostQueriesWithResponseMap<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
  TData,
>(
  args: UseHostQueriesWithResponseMapOptions<Registry, Method, TData>,
): unknown {
  const queryClient = useQueryClient();
  const readiness = useReactiveHostReadiness(args.client);
  const baseOptions = args.options ?? {};
  useProvidersChangedHost(
    args.requests.some(
      (request) =>
        request.method === "agent.gui.listModels" ||
        request.method === "agent.gui.listCommands",
    ) &&
      baseOptions.enabled !== false &&
      baseOptions.subscribed !== false
      ? readiness.hostId
      : null,
  );
  const servedByCloud = useServedByCloud();
  const { requests } = args;
  const queries = requests.map((request) =>
    hostQueryOptions(args, request, { readiness, servedByCloud }, queryClient),
  );
  const requesterHostId = readiness.hostId;
  const viewResults = useCallback(
    (
      results: Array<UseQueryResult<TData, HostRpcError>>,
    ): Array<HostQueryResult<TData>> =>
      results.map((result, index) =>
        withComputerNeeded(
          result,
          isComputerNeeded(
            requests[index].method,
            requesterHostId,
            servedByCloud,
          ),
        ),
      ),
    [requests, requesterHostId, servedByCloud],
  );
  const callerCombine = hasCombine(args) ? args.combine : null;
  const combine = useCallback(
    (results: Array<UseQueryResult<TData, HostRpcError>>) =>
      callerCombine === null ? null : callerCombine(viewResults(results)),
    [callerCombine, viewResults],
  );
  const answer: unknown = useQueries(
    callerCombine === null ? { queries } : { queries, combine },
  );
  // Without a caller's combine the answer is the results themselves, viewed
  // here rather than through a combine of ours: a combine's answer is
  // deep-compared, which would read, and so track, every field of every
  // result.
  return callerCombine === null && isQueryResultList<TData>(answer)
    ? viewResults(answer)
    : answer;
}

function isQueryResultList<TData>(
  answer: unknown,
): answer is Array<UseQueryResult<TData, HostRpcError>> {
  return Array.isArray(answer);
}

/**
 * What a batch's requester is and whether Traycer cloud serves, which decide
 * whether a request needs a computer this app cannot reach.
 */
interface HostQueryRequester {
  readonly readiness: ReactiveHostReadiness;
  readonly servedByCloud: boolean;
}

/** Shared query construction for single-host and fleet observers. */
export function hostQueryOptions<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
  TData,
>(
  args: UseHostQueriesWithResponseMapOptions<Registry, Method, TData>,
  request: HostRequestSpec<Registry, Method>,
  requester: HostQueryRequester,
  queryClient: QueryClient,
) {
  const { client, options, mapResponse } = args;
  const { readiness } = requester;
  const computerNeeded = isComputerNeeded(
    request.method,
    readiness.hostId,
    requester.servedByCloud,
  );
  const conditionPollCoordinator =
    getConditionPollEpisodeCoordinator(queryClient);
  const baseOptions = options ?? {};
  const { meta, poll, select, ...queryOptionsWithoutReservedFields } =
    baseOptions;

  const identity = request.cacheKeyIdentity ?? args.cacheKeyIdentity;
  const methodKey =
    request.operationScope === undefined
      ? queryKeys.hostMethod<Registry, Method>(
          readiness.hostId,
          request.method,
          request.params,
        )
      : [
          ...queryKeys.hostScope(readiness.hostId),
          "operation",
          ...request.operationScope,
          request.method,
          request.params,
        ];
  const queryKey: QueryKey = [
    ...methodKey,
    ...(identity === undefined ? [] : [identity]),
  ];
  // Boundary-wrapped like `useHostQueryWithResponseMap`'s request:
  // non-control-flow throws from caller-supplied `mapResponse` are
  // `HostRpcError`, while coordinator control flow is cancellation.
  const fetcher = ({
    client: queryClient,
    signal,
  }: QueryFunctionContext): Promise<TData> =>
    withHostQueryErrorBoundary(request.method, async () => {
      // Refused here as dispatch would refuse it, so nothing is sent.
      if (computerNeeded) {
        return Promise.reject<TData>(computerNeededError(request.method));
      }
      if (client === null) {
        return Promise.reject<TData>(
          hostClientUnavailableError(request.method),
        );
      }
      args.preflight?.();
      const requirement = args.requiredHostMethodVersion?.(request) ?? null;
      const responseTimeoutMs = args.responseTimeoutMs;
      const acceptModelCatalog = beginModelCatalogRead({
        method: request.method,
        client,
        hostId: readiness.hostId,
        queryClient,
        queryKey,
        signal,
      });
      let response: ResponseOfMethod<Registry, Method>;
      if (
        responseTimeoutMs !== undefined ||
        request.copyReadRetryId !== undefined ||
        request.dispatchSignal !== undefined
      ) {
        response = await client.requestWithOptions(
          request.method,
          request.params,
          {
            responseTimeoutMs: responseTimeoutMs ?? null,
            idempotencyKey: null,
            requiredHostMethodVersion: requirement,
            signal,
            copyReadRetryId: request.copyReadRetryId,
            ...(request.dispatchSignal === undefined
              ? {}
              : { dispatchSignal: request.dispatchSignal }),
          },
        );
      } else if (requirement === null) {
        response = await client.requestWithSignal(
          request.method,
          request.params,
          signal,
        );
      } else {
        response = await client.requestWithSignalRequiringHostMethodVersion(
          request.method,
          request.params,
          signal,
          requirement,
        );
      }
      return mapResponse({
        response: acceptModelCatalog(response),
        queryClient,
        queryKey,
      });
    });
  const tablePollingOptions = conditionPollCoordinator.pollOptionsFor(
    request.method,
    poll,
  );
  return queryOptions<TData, HostRpcError, TData>({
    ...queryOptionsWithoutReservedFields,
    ...tablePollingOptions,
    ...(request.method === "agent.gui.listModels" &&
    baseOptions.structuralSharing === undefined
      ? { structuralSharing: shareModelCatalogResult }
      : {}),
    // The refusal is lasting until a computer serves, which moves the key.
    ...(computerNeeded ? { retry: false } : {}),
    ...(request.method === "epic.getTaskContexts"
      ? {
          structuralSharing: (previous: unknown, incoming: unknown) => {
            const share = baseOptions.structuralSharing;
            let shared: unknown = incoming;
            if (typeof share === "function") shared = share(previous, incoming);
            else if (share !== false)
              shared = replaceEqualDeep(previous, incoming);
            return admitTaskContextsWrite(queryKey, shared);
          },
        }
      : {}),
    // A throw inside a caller-supplied `select` is stored by the observer as
    // `result.error` - the same `HostRpcError`-typed channel the queryFn
    // boundary protects - so it must be normalized too. Mirrors
    // `useHostQueryWithResponseMap` in `use-host-query.ts`.
    select:
      select === undefined
        ? undefined
        : (data) => {
            try {
              return select(data);
            } catch (error) {
              throw toHostRpcError(error, request.method);
            }
          },
    queryKey,
    queryFn: fetcher,
    // Reserved key wins over caller meta; the coordinator latches it once.
    meta: stampHostRpcMethod(meta, request.method),
    // A function-form `enabled` must still be evaluated per-query - not
    // collapsed to a boolean up front - or a caller's dynamic condition is
    // silently replaced by "always true" the moment a client is bound.
    // Mirrors `useHostQueryWithResponseMap` in `use-host-query.ts`.
    enabled: (query) => {
      if (!computerNeeded && (client === null || !readiness.canExecute)) {
        return false;
      }
      const callerEnabled = options?.enabled;
      return typeof callerEnabled === "function"
        ? callerEnabled(query)
        : (callerEnabled ?? true);
    },
  });
}

function hasCombine<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
  TData,
>(
  args: UseHostQueriesWithResponseMapOptions<Registry, Method, TData>,
): args is UseHostQueriesWithResponseMapAndCombineOptions<
  Registry,
  Method,
  TData,
  unknown
> {
  return "combine" in args;
}
