import { useCallback, useSyncExternalStore } from "react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useHostBinding } from "@/lib/host";
import { subscribeToHostDirectory } from "@/lib/host/host-directory-subscription";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * The signed-in account's computers, each with its owner, or `null` until their
 * list has been read (`HostDirectoryService.listedEntries()`).
 *
 * The rows of `useHostDirectoryList` reach a caller through a query, a beat
 * after the directory has its answer. For who owns a computer that beat matters:
 * this machine is there from the start, and only the answer names its owner.
 */
export function useListedHosts(): readonly HostDirectoryEntry[] | null {
  const directory = useHostBinding()?.directory ?? null;
  const subscribe = useCallback(
    (callback: () => void) => {
      if (directory === null) return () => undefined;
      const subscription = subscribeToHostDirectory(directory, callback);
      // Another account's list is not this one's, and the directory says
      // nothing until it has read the new one.
      const unsubscribeAuth = useAuthStore.subscribe(callback);
      return () => {
        unsubscribeAuth();
        subscription.dispose();
      };
    },
    [directory],
  );
  const getSnapshot = useCallback(
    () => directory?.listedEntries() ?? null,
    [directory],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
