import type {
  QueryObserverPendingResult,
  QueryObserverSuccessResult,
} from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostQueryResult } from "@/hooks/host/use-host-query";

/**
 * What a stubbed `useHostQuery` answers: a disabled read with no data, or a
 * settled one with `data`. Every field the real hook's result carries,
 * `computerNeeded` included, so a consumer that reads `error`, `status`,
 * `isPending` or `computerNeeded` sees what it would in the app rather than
 * `undefined`.
 */
export function stubHostQueryResult<TData>(
  data: TData | undefined,
): HostQueryResult<TData> {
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
    fetchStatus: "idle",
    refetch: () => Promise.reject(new Error("a stubbed host read refetched")),
    promise: new Promise<TData>(() => undefined),
  } as const;
  if (data === undefined) {
    // A disabled read: pending with nothing fetching, as TanStack reports a
    // query whose `enabled` is false.
    const disabled: QueryObserverPendingResult<TData, HostRpcError> = {
      ...shared,
      data: undefined,
      isEnabled: false,
      isFetched: false,
      isPending: true,
      isSuccess: false,
      status: "pending",
    };
    return { ...disabled, computerNeeded: false };
  }
  const success: QueryObserverSuccessResult<TData, HostRpcError> = {
    ...shared,
    data,
    isEnabled: true,
    isFetched: true,
    isPending: false,
    isSuccess: true,
    status: "success",
  };
  return { ...success, computerNeeded: false };
}
