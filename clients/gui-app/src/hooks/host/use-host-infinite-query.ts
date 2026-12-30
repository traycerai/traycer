import {
  infiniteQueryOptions,
  useInfiniteQuery,
  useQueryClient,
  type GetNextPageParamFunction,
  type InfiniteData,
  type QueryKey,
  type UseInfiniteQueryResult,
} from "@tanstack/react-query";
import type {
  HostRpcError,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { HostRequestControlFlowError } from "@traycer-clients/shared/host-client/host-request-coordinator";
import { computerNeededError } from "@/hooks/host/use-computer-needed";
import {
  hostClientUnavailableError,
  dispatchLifetime,
  failedAttemptOutcome,
  runHostQueryPreflight,
  useHostQueryEntry,
  type HostQueryEntryArgs,
} from "@/hooks/host/use-host-query";
import { stampHostRpcMethod } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  guardedHostSelect,
  withHostQueryErrorBoundary,
} from "@/lib/query/host-query-error-boundary";

export interface UseHostInfiniteQueryOptions<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
  TSelected,
  TPage = ResponseOfMethod<Registry, Method>,
> extends HostQueryEntryArgs<Registry, Method> {
  /** What is sent for the page at `cursor`, `null` for the first page. */
  readonly pageRequest: (
    cursor: string | null,
  ) => RequestOfMethod<Registry, Method>;
  readonly nextCursor: GetNextPageParamFunction<string | null, TPage>;
  /** Validates the response and supplies the page stored together with its data. */
  readonly acceptPage: (
    page: ResponseOfMethod<Registry, Method>,
    cursor: string | null,
    queryKey: QueryKey,
  ) => TPage;
  readonly select: (data: InfiniteData<TPage, string | null>) => TSelected;
  /** Runs before each page goes out; a throw refuses it with nothing sent. */
  readonly preflight: () => void;
  /** The method's declared response allowance; `null` keeps the ordinary one. */
  readonly responseTimeoutMs: number | null;
  readonly enabled: boolean;
  readonly subscribed?: boolean;
  readonly dispatchIsCurrent?: (signal: AbortSignal) => boolean;
  readonly placeholderData?: (
    previous: InfiniteData<TPage, string | null> | undefined,
    query: { readonly queryKey: QueryKey } | undefined,
  ) => InfiniteData<TPage, string | null> | undefined;
  /** Empty keeps the app's default. */
  readonly freshness: { readonly staleTime?: number };
}

/**
 * `useHostQuery` for a list its host answers one page at a time. `params`
 * names the whole list, so every page is one cache entry and a reload reads
 * them again from the first.
 *
 * It does not check that the peer answering a later page is the one the key
 * names, as `useHostQuery` does. A method that can move between peers
 * (`account-wide`) needs that check added here first.
 */
export function useHostInfiniteQuery<
  Registry extends HostRpcRegistry,
  Method extends keyof Registry & keyof HostRpcRegistry & string,
  TSelected,
  TPage = ResponseOfMethod<Registry, Method>,
>(
  args: UseHostInfiniteQueryOptions<Registry, Method, TSelected, TPage>,
): {
  readonly query: UseInfiniteQueryResult<TSelected, HostRpcError>;
  readonly entryHash: string;
} {
  const { client, method } = args;
  const queryClient = useQueryClient();
  const { queryKey, canExecute, computerNeeded } = useHostQueryEntry<
    Registry,
    Method
  >(args);
  // The boundary's silent cancellation alone leaves the fetch in flight,
  // where the host's recovery sweep does not reach it.
  const cancelCurrentFetch = (): void => {
    void queryClient.cancelQueries(
      { queryKey, exact: true },
      { revert: true, silent: true },
    );
  };
  const readPage = ({
    pageParam,
    signal,
  }: {
    readonly pageParam: string | null;
    readonly signal: AbortSignal;
  }): Promise<TPage> =>
    withHostQueryErrorBoundary(method, async () => {
      const guardRecord = { asked: false, refused: false };
      const checkStanding = () => {
        if (args.dispatchIsCurrent?.(signal) === false)
          throw new HostRequestControlFlowError("request-superseded");
      };
      if (computerNeeded) throw computerNeededError(method);
      if (client === null) throw hostClientUnavailableError(method);
      runHostQueryPreflight(args.preflight, signal, cancelCurrentFetch);
      runHostQueryPreflight(checkStanding, signal, cancelCurrentFetch);
      try {
        const page = await client.requestWithOptions(
          method,
          args.pageRequest(pageParam),
          {
            responseTimeoutMs: args.responseTimeoutMs,
            idempotencyKey: null,
            requiredHostMethodVersion: null,
            signal,
            ...dispatchLifetime(signal, args.dispatchIsCurrent, guardRecord),
          },
        );
        runHostQueryPreflight(checkStanding, signal, cancelCurrentFetch);
        return args.acceptPage(page, pageParam, queryKey);
      } catch (error) {
        throw failedAttemptOutcome(error, {
          guardRecord,
          signal,
          cancelCurrentFetch,
        });
      }
    });
  const query = useInfiniteQuery(
    infiniteQueryOptions<
      TPage,
      HostRpcError,
      TSelected,
      QueryKey,
      string | null
    >({
      queryKey,
      queryFn: readPage,
      initialPageParam: null,
      getNextPageParam: args.nextCursor,
      select: guardedHostSelect(args.select, method),
      ...(args.placeholderData === undefined
        ? {}
        : { placeholderData: args.placeholderData }),
      ...(args.subscribed === undefined ? {} : { subscribed: args.subscribed }),
      meta: stampHostRpcMethod(undefined, method),
      // A computer-needed read runs, to settle on its refusal at once.
      enabled:
        args.enabled && (computerNeeded || (client !== null && canExecute)),
      ...(computerNeeded ? { retry: false } : {}),
      ...args.freshness,
    }),
  );
  return {
    query,
    entryHash: queryClient.defaultQueryOptions({ queryKey }).queryHash,
  };
}
