import { useCallback, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useHostBinding } from "@/lib/host";
import { listedOffline } from "@/lib/host/lease-unavailability";

/** Unbound pool composers and the session strip speak for the whole fleet.
 * A named composer speaks only for its own computer. */
export function useNetworkBlocked(hostId: string | null): boolean {
  const ids = useSelectionAuthorityStore(
    useShallow((state) =>
      state.leases.flatMap((lease) =>
        (hostId === null || hostId === lease.hostId) &&
        lease.dead?.reason === "offline" &&
        lease.dead.relayReached === false
          ? [lease.hostId]
          : [],
      ),
    ),
  );
  const binding = useHostBinding();
  const directory = ids.length > 0 ? binding?.directory : undefined;
  const subscribe = useCallback(
    (notify: () => void) => {
      const subscription = directory?.onChange(notify);
      return () => subscription?.dispose();
    },
    [directory],
  );
  const read = () => ids.some((id) => !listedOffline(directory?.findById(id)));
  return useSyncExternalStore(subscribe, read, read);
}
