import {
  infiniteQueryOptions,
  useInfiniteQuery,
  useQueryClient,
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
import { HostBelowMinimumError } from "@/lib/host/host-below-minimum-error";
import { computerNeededError } from "@/hooks/host/use-computer-needed";
import {
  hostClientUnavailableError,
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
> extends HostQueryEntryArgs<Registry, Method> {
  /** What is sent for the page at `cursor`, `null` for the first page. */
  readonly pageRequest: (
    cursor: string | null,
  ) => RequestOfMethod<Registry, Method>;
  readonly nextCursor: (
    page: ResponseOfMethod<Registry, Method>,
  ) => string | null;
  /** Throws for an answer that is not the page asked for, failing the read. */
  readonly checkPage: (
    page: ResponseOfMethod<Registry, Method>,
    cursor: string | null,
  ) => void;
  readonly select: (
    data: InfiniteData<ResponseOfMethod<Registry, Method>, string | null>,
  ) => TSelected;
  /** Runs before each page goes out; a throw refuses it with nothing sent. */
  readonly preflight: () => void;
  /** The method's declared response allowance; `null` keeps the ordinary one. */
  readonly responseTimeoutMs: number | null;
  readonly enabled: boolean;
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
>(
  args: UseHostInfiniteQueryOptions<Registry, Method, TSelected>,
): UseInfiniteQueryResult<TSelected, HostRpcError> {
  type Page = ResponseOfMethod<Registry, Method>;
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
  }): Promise<Page> =>
    withHostQueryErrorBoundary(method, async () => {
      if (computerNeeded) throw computerNeededError(method);
      if (client === null) throw hostClientUnavailableError(method);
      runHostQueryPreflight(args.preflight, signal, cancelCurrentFetch);
      try {
        const page = await client.requestWithOptions(
          method,
          args.pageRequest(pageParam),
          {
            responseTimeoutMs: args.responseTimeoutMs,
            idempotencyKey: null,
            requiredHostMethodVersion: null,
            signal,
          },
        );
        args.checkPage(page, pageParam);
        return page;
      } catch (error) {
        if (error instanceof HostBelowMinimumError) cancelCurrentFetch();
        throw error;
      }
    });
  return useInfiniteQuery(
    infiniteQueryOptions<
      Page,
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
      meta: stampHostRpcMethod(undefined, method),
      // A computer-needed read runs, to settle on its refusal at once.
      enabled:
        args.enabled && (computerNeeded || (client !== null && canExecute)),
      ...(computerNeeded ? { retry: false } : {}),
      ...args.freshness,
    }),
  );
}
