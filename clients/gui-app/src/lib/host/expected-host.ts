import type { QueryClient } from "@tanstack/react-query";
import type { ExpectedHost } from "@traycer-clients/shared/environment/expected-host";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { PROVIDER_INVALIDATIONS } from "@/hooks/providers/invalidations";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";

/**
 * The computer a person acts from, for a write whose environment came from that
 * computer's own placement. `client` addresses `hostId`; with either absent the
 * write names no computer. A computer in no environment re-reads as null. A
 * re-read marks the computer's placement and provider lists stale, so the
 * screen follows where the computer is now.
 */
export function expectedHostOf(
  client: HostRequester<HostRpcRegistry> | null,
  hostId: string | null,
  queryClient: QueryClient,
): ExpectedHost | null {
  if (client === null || hostId === null) return null;
  return {
    hostId,
    readEnvironmentId: async () => {
      const binding = await client.request("environment.host.read", {});
      for (const method of ["environment.host.read", ...PROVIDER_INVALIDATIONS])
        void queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(hostId, method),
        });
      return binding.sharingGeneration === null
        ? null
        : binding.environment.environmentId;
    },
  };
}
