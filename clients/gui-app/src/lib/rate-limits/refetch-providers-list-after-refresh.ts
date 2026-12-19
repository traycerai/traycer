import { hostQueryKeys } from "@/lib/query-keys";
import type { ProviderRateLimitFetchScope } from "@/lib/rate-limits/provider-rate-limit-fetch";

function isBaseProvidersListQueryKey(queryKey: readonly unknown[]): boolean {
  const params = queryKey[3];
  return (
    typeof params === "object" &&
    params !== null &&
    "native" in params &&
    params.native === null
  );
}

/**
 * Ends a person's Refresh click: once every read the click started has
 * settled, one `providers.list` refetch for that host, so each profile card's
 * Updated time moves to the capture time the host stamped on the reading it
 * now holds. A reading's own `lastGoodAt` cannot date a card: it is when this
 * renderer received the reading, and an unforced read can be answered from a
 * gauge as old as the host's floor. One refetch per click, however many
 * accounts the click read. Covers both the local host key and environment-
 * scoped `{ native: null, expectedEnvironmentId }` entries without disturbing
 * native sub-queries (`native !== null`).
 */
export async function refetchProvidersListAfterRefresh(
  scope: ProviderRateLimitFetchScope | null,
  reads: readonly Promise<unknown>[],
): Promise<void> {
  await Promise.allSettled(reads);
  if (scope === null) return;
  await scope.queryClient.invalidateQueries({
    queryKey: hostQueryKeys.methodScope(scope.hostId, "providers.list"),
    predicate: (query) => isBaseProvidersListQueryKey(query.queryKey),
  });
}
