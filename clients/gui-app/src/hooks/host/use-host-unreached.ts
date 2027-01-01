import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useCallback, useSyncExternalStore } from "react";
import { useHostBinding } from "@/lib/host";
import { subscribeToHostDirectory } from "@/lib/host/host-directory-subscription";
import { leaseUnavailability } from "@/lib/host/lease-unavailability";
import { selectionAuthorityReader } from "@/stores/host/selection-authority-store";

/** Only the wording matters here. A version or endpoint update doesn't change it. */
export function useHostUnreached(
  source: string | HostDirectoryEntry | null,
): boolean {
  const binding = useHostBinding();
  // A caller that already displays the directory row supplies it directly.
  const hostId = typeof source === "string" ? source : (source?.hostId ?? null);
  const directory = typeof source === "string" ? binding?.directory : null;
  const subscribe = useCallback(
    (notify: () => void) => {
      if (hostId === null) return () => undefined;
      const unsubscribe = selectionAuthorityReader.subscribe(notify);
      if (!directory) return unsubscribe;
      const listing = subscribeToHostDirectory(directory, notify);
      return () => {
        unsubscribe();
        listing.dispose();
      };
    },
    [hostId, directory],
  );
  const read = () => {
    if (hostId === null) return false;
    const lease = selectionAuthorityReader
      .getState()
      .leases.find((item) => item.hostId === hostId);
    return (
      lease?.dead?.reason === "offline" &&
      leaseUnavailability(
        lease,
        typeof source === "string" ? directory?.findById(hostId) : source,
      ) === "unreached"
    );
  };
  return useSyncExternalStore(subscribe, read, read);
}
