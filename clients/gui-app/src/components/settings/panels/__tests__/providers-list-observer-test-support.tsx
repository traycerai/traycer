import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import type { HostRpcRegistry } from "@/lib/host";

/**
 * Observes the providers list as the Settings page does, so the list read a
 * sign-in asks for after its answer reaches the host.
 */
export function ProvidersListObserver({
  client,
}: {
  readonly client: HostClient<HostRpcRegistry>;
}): null {
  useProvidersListForClient(client, { enabled: true, subscribed: true });
  return null;
}
