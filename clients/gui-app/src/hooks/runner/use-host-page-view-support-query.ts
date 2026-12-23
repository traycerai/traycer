import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type {
  HostPageViewBridge,
  HostPageViewSupport,
} from "@traycer-clients/shared/platform/host-page-view";
import {
  runnerHostQueryScopeId,
  runnerQueryKeys,
} from "@/lib/query-keys/runner-mutation-keys";

function hostPageViewSupportQueryOptions(bridge: HostPageViewBridge) {
  return queryOptions({
    queryKey: runnerQueryKeys.hostPageViewSupport(
      runnerHostQueryScopeId(bridge),
    ),
    queryFn: () => bridge.support(),
    // The OS and web view versions do not change while the app runs.
    staleTime: Infinity,
  });
}

/** Which host loopback pages this device's OS and web view can open; `null` for none. */
export function useHostPageViewSupportQuery(
  bridge: HostPageViewBridge,
): UseQueryResult<HostPageViewSupport | null> {
  return useQuery(hostPageViewSupportQueryOptions(bridge));
}
