import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { relayIsRoute, useRelayBlocked } from "@/stores/host/relay-link";

/** A local socket or an independently offline computer has its own verdict. */
export function useRelayBlockedFor(hostId: string | null): boolean {
  const blocked = useRelayBlocked();
  const entry = useHostDirectoryEntry(blocked ? hostId : null);
  return blocked && relayIsRoute(entry);
}
