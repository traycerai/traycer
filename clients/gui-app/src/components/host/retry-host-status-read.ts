import type { QueryClient } from "@tanstack/react-query";
import { environmentStatusQueryOptions } from "@/hooks/environment/use-registered-host-environment-statuses";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { redialHostForRetry } from "@/lib/host/session-connectivity";

/**
 * Try again's whole effect on `hostId`: wakes its waiting session, forgets the
 * refusal the messenger keeps for it, and starts its status read, enabled or
 * not. Started rather than refetched: a demoted row's own read is disabled,
 * and a refetch skips a disabled query.
 */
export function retryHostStatusRead(
  queryClient: QueryClient,
  binding: Pick<HostRuntimeBinding<HostRpcRegistry>, "hostClient"> | null,
  hostId: string,
): void {
  redialHostForRetry(hostId);
  void queryClient
    .fetchQuery({
      ...environmentStatusQueryOptions(binding, hostId, true),
      staleTime: 0,
    })
    .catch(() => undefined);
}
