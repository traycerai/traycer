import { useCallback } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";

/**
 * A `useSyncExternalStore` subscribe that hears one cache entry's events
 * only. The cache tells every listener at once when any query is built, which
 * happens while some other component renders: a listener on the whole cache
 * whose snapshot has moved since its last commit then schedules its own
 * component during that render. `null` hears nothing.
 *
 * Hashed by the query client, so it is the spelling the cache files the entry
 * under, including the app's own `queryKeyHashFn`.
 */
export function useQueryEntrySubscribe(
  queryKey: QueryKey | null,
): (onChange: () => void) => () => void {
  const queryClient = useQueryClient();
  const hash =
    queryKey === null
      ? null
      : queryClient.defaultQueryOptions({ queryKey }).queryHash;
  return useCallback(
    (onChange: () => void) => {
      if (hash === null) return () => undefined;
      return queryClient.getQueryCache().subscribe((event) => {
        // Query-level events only: observer events fire as components render
        // and never move the entry's state.
        if (
          event.query.queryHash === hash &&
          (event.type === "added" ||
            event.type === "removed" ||
            event.type === "updated")
        )
          onChange();
      });
    },
    [queryClient, hash],
  );
}
