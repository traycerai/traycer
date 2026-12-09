import type {
  QueryObserverPendingResult,
  QueryObserverSuccessResult,
  UseQueryResult,
} from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";

/**
 * What a stubbed `useHostQuery` answers: a pending read with no data, or a
 * settled one with `data`. Every field a real TanStack result carries, so a
 * consumer that reads `error`, `status` or `isPending` sees what it would in
 * the app rather than `undefined`.
 */
export function stubHostQueryResult<TData>(
  data: TData | undefined,
): UseQueryResult<TData, HostRpcError> {
  const shared = {
    dataUpdatedAt: data === undefined ? 0 : 1,
    error: null,
    errorUpdatedAt: 0,
    failureCount: 0,
    failureReason: null,
    errorUpdateCount: 0,
    isError: false,
    isFetchedAfterMount: data !== undefined,
    isFetching: false,
    isLoadingError: false,
    isInitialLoading: false,
    isLoading: false,
    isPaused: false,
    isPlaceholderData: false,
    isRefetchError: false,
    isRefetching: false,
    isStale: false,
    isEnabled: true,
    fetchStatus: "idle",
    refetch: () => Promise.reject(new Error("a stubbed host read refetched")),
    promise: new Promise<TData>(() => undefined),
  } as const;
  if (data === undefined) {
    const pending: QueryObserverPendingResult<TData, HostRpcError> = {
      ...shared,
      data: undefined,
      isFetched: false,
      isPending: true,
      isSuccess: false,
      status: "pending",
    };
    return pending;
  }
  const success: QueryObserverSuccessResult<TData, HostRpcError> = {
    ...shared,
    data,
    isFetched: true,
    isPending: false,
    isSuccess: true,
    status: "success",
  };
  return success;
}
