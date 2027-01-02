import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";

/**
 * The client for the host `hostId` names, for a read only some renders need.
 * `null` resolves to no client. Unlike `useHostClientForHostId`, it never
 * follows the effective host, and it works where no host runtime is mounted.
 */
export function useNamedHostClient(
  hostId: string | null,
): HostClient<HostRpcRegistry> | null {
  const binding = useHostBinding();
  return useMemo(
    () => (hostId === null ? null : resolveNamedHostClient(binding, hostId)),
    [binding, hostId],
  );
}
