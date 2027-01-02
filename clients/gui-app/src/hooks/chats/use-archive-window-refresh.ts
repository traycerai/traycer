import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  useHostQuery,
  type UseHostQueryOptions,
} from "@/hooks/host/use-host-query";
import { hostQueryKeys } from "@/lib/query-keys";

const METHOD = "epic.listArchivedChatRecords";

export function useArchiveWindowRefresh(
  args: Omit<UseHostQueryOptions<HostRpcRegistry, typeof METHOD>, "method">,
) {
  return useHostQuery<HostRpcRegistry, typeof METHOD>({
    ...args,
    method: METHOD,
    options: { retry: false, ...args.options },
  });
}

export function invalidateArchivedChatRecords(
  queryClient: QueryClient,
  epicId: string,
): void {
  refreshArchivedChatRecords(queryClient, {
    predicate: ({ queryKey }) =>
      hostQueryKeys.matchesTaskMethodOnAnyHost(queryKey, METHOD, epicId),
  });
}

export function invalidateArchivedChatRecordsOnHost(
  queryClient: QueryClient,
  hostId: string,
): void {
  refreshArchivedChatRecords(queryClient, {
    queryKey: hostQueryKeys.methodScope(hostId, METHOD),
  });
}

function refreshArchivedChatRecords(
  queryClient: QueryClient,
  filters: QueryFilters,
): void {
  // Invalidation can join the first in-flight read when there is no cached
  // answer. Cancel first so a reply from before the change cannot settle it.
  void queryClient
    .cancelQueries(filters)
    .then(() =>
      queryClient.invalidateQueries(filters, { cancelRefetch: false }),
    );
}
