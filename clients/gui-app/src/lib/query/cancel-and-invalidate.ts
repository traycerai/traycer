import type { QueryClient, QueryFilters } from "@tanstack/react-query";

export function cancelAndInvalidate(
  client: QueryClient,
  filters: QueryFilters,
): void {
  // Invalidation can join a first fetch with no cached data. The replacement
  // needs to start after the change the caller observed.
  void client
    .cancelQueries(filters)
    .then(() => client.invalidateQueries(filters, { cancelRefetch: false }));
}
