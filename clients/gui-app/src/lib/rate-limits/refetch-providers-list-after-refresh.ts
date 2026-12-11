import { providersListQueryKey } from "@/lib/query-keys";
import type { ProviderRateLimitFetchScope } from "@/lib/rate-limits/provider-rate-limit-fetch";

/**
 * Ends a person's Refresh click: once every read the click started has
 * settled, one `providers.list` refetch for that host, so each profile card's
 * Updated time moves to the capture time the host stamped on the reading it
 * now holds. A reading's own `lastGoodAt` cannot date a card: it is when this
 * renderer received the reading, and an unforced read can be answered from a
 * gauge as old as the host's floor. One refetch per click, however many
 * accounts the click read.
 */
export async function refetchProvidersListAfterRefresh(
  scope: ProviderRateLimitFetchScope | null,
  reads: readonly Promise<unknown>[],
): Promise<void> {
  await Promise.allSettled(reads);
  if (scope === null) return;
  await scope.queryClient.invalidateQueries({
    queryKey: providersListQueryKey(scope.hostId),
    exact: true,
  });
}
