import { QueryClient } from "@tanstack/react-query";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";

/**
 * The query client of a browser test page. A failed read fails at once, and a
 * key that holds a service names that instance, as in the app. TanStack's own
 * hash reads the service's fields, so a field that changes, such as a bearer,
 * would move the query to a new, empty entry.
 */
export function createPageQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, queryKeyHashFn: hashAppQueryKey },
    },
  });
}
