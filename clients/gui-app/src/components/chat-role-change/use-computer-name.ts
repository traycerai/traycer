import { relayIsRoute, useRelayBlocked } from "@/stores/host/relay-link";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { hostNameFromLabel } from "@/lib/host/host-name";

export function useComputerName(hostId: string): string | null {
  const entry = useHostDirectoryEntry(hostId);
  if (useRelayBlocked() && relayIsRoute(entry)) return null;
  return hostNameFromLabel(entry?.label ?? null, hostId);
}
