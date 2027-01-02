import type { Query, QueryClient } from "@tanstack/react-query";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import {
  useHostQuery,
  type UseHostQueryOptions,
} from "@/hooks/host/use-host-query";
import { cancelAndInvalidate } from "@/lib/query/cancel-and-invalidate";
import { hostQueryKeys } from "@/lib/query-keys";

const METHOD = "epic.listArchivedChatRecords";
const queuedArchiveReads = new WeakSet<Query>();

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
  const cache = queryClient.getQueryCache();
  // An unreadable frame cannot name its task. Let each in-flight read finish
  // and owe it one later read, however many unreadable frames arrive meanwhile.
  for (const query of cache.findAll({ queryKey, fetchStatus: "fetching" })) {
    const pending = query.promise;
    if (pending === undefined || queuedArchiveReads.has(query)) continue;
    queuedArchiveReads.add(query);
    const refresh = (): void => {
      queuedArchiveReads.delete(query);
      if (cache.get(query.queryHash) !== query) return;
      void queryClient.invalidateQueries(
        { queryKey: query.queryKey, exact: true },
        { cancelRefetch: false },
      );
    };
    void pending.then(refresh, refresh);
  }
  void queryClient.invalidateQueries({ queryKey }, { cancelRefetch: false });
}
