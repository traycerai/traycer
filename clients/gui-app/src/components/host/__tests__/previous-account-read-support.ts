import { waitFor } from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import { expect } from "vitest";
import { hostQueryKeys } from "@/lib/query-keys";

/** Resolves once the one previous-account read in `queryClient` has settled on a failure. */
export async function previousAccountReadFailed(
  queryClient: QueryClient,
): Promise<void> {
  await waitFor(() => {
    expect(
      queryClient
        .getQueryCache()
        .findAll({
          predicate: (query) =>
            hostQueryKeys.matchesMethodOnAnyHost(
              query.queryKey,
              "host.previousAccount.read",
            ),
        })
        .map((query) => [query.state.status, query.state.fetchStatus]),
    ).toEqual([["error", "idle"]]);
  });
}
