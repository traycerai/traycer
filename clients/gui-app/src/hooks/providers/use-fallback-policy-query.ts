import type { UseQueryResult } from "@tanstack/react-query";
import type { ProvidersFallbackPolicyGetResponse } from "@traycer/protocol/host/fallback-policy";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useHostClient } from "@/lib/host";
import { useHostQuery } from "@/hooks/host/use-host-query";

// Stable params identity so the host-scoped query key stays referentially
// constant across renders.
const FALLBACK_POLICY_PARAMS = {};

/**
 * Reads the fallback policy in effect on the SURFACE's host, and `source`
 * says whose it is: the signed-in user's own, or - on a team-owned computer -
 * the team's, which every member reads and only the team's own page sets.
 *
 * `useHostClient()` and not the app-wide client: the settings panel re-provides
 * `HostRuntimeContext` with the scoped client, so this resolves to whichever
 * host the sidebar picker names. The policy is stored PER HOST
 * (`provider-accounts.json` is machine-local), so reading it through the active
 * host while the page named another would show one machine's settings under
 * another machine's name - and, worse, save them there.
 *
 * The response carries two things beside the policy: `storedPolicyUnreadable`,
 * which the panel must surface rather than swallow (the host deliberately
 * returns the default settings with routing off instead of throwing, precisely
 * so the user can overwrite a corrupt row), and `inFlightCount`, which is derived per read and
 * so is only as fresh as the last one. The panel shows the polled count from
 * `useFallbackInFlightCountQuery` instead, and this one only until that
 * answers.
 *
 * On a `source: "own"` host the first read also SEEDS the user's model groups
 * host-side when they have never been established. That is why the panel
 * always reads before it writes: an explicit save of empty groups after a read
 * sticks as "deliberately emptied", while the same save before any read would
 * be silently re-seeded. On `"team"` nothing is written by a read at all - the
 * team's row is the environment's to write - and the panel offers no save.
 */
export function useFallbackPolicyQuery(): UseQueryResult<
  ProvidersFallbackPolicyGetResponse,
  HostRpcError
> {
  const client = useHostClient();
  return useHostQuery({
    cacheKeyIdentity: undefined,
    client,
    method: "providers.fallbackPolicy.get",
    params: FALLBACK_POLICY_PARAMS,
    // No options, so this takes the app-wide defaults - which include
    // `refetchOnWindowFocus: false` and `refetchOnReconnect: false`
    // (`lib/query-client.ts`) - and no `poll: true`, so the table's fixed
    // cadence for this method is NOT this query's. It belongs to
    // `useFallbackInFlightCountQuery`, which polls the same method under its
    // own cache entry. This entry must stay out of it: `set` writes its response
    // into it in place (`setQueriesData`), and a poll landing after that write
    // would put the pre-save policy back.
    //
    // Nothing ambient re-reads this row. The re-reads to expect are the page's
    // read-back after a save whose reply was lost, and the host-scope sweep
    // (`lib/host/query-invalidator.ts`) on availability recovery or key
    // rotation.
    options: null,
  });
}
