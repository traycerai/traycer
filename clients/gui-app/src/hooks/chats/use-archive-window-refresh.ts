import type { QueryClient } from "@tanstack/react-query";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  useHostQuery,
  type UseHostQueryOptions,
} from "@/hooks/host/use-host-query";
import { cancelAndInvalidate } from "@/lib/query/cancel-and-invalidate";
import { invalidateAfterRead } from "@/lib/query/invalidate-after-read";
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
  cancelAndInvalidate(queryClient, {
    predicate: ({ queryKey }) =>
      hostQueryKeys.matchesTaskMethodOnAnyHost(queryKey, METHOD, epicId),
  });
}

export function invalidateArchivedChatRecordsOnHost(
  queryClient: QueryClient,
  hostId: string,
): void {
  const queryKey = hostQueryKeys.methodScope(hostId, METHOD);
  // An unreadable frame cannot name its task. Owe each affected read one
  // follow-up for the whole burst.
  for (const query of queryClient.getQueryCache().findAll({ queryKey }))
    void invalidateAfterRead(queryClient, query.queryKey);
}
