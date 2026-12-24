import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useHostBinding } from "@/lib/host";

/**
 * Every host the account is known to have, or `null` until its list has been
 * read (`HostDirectoryService.knownHostIds()`). Only with this answer does a
 * host's absence mean the account no longer has it.
 *
 * The directory is SUBSCRIBED like `useHostDiscoveryConcluded` next door, and
 * its answer is flattened to one string so `useSyncExternalStore`'s
 * `Object.is` check is exact with no snapshot cache. No binding - a shell
 * before its runtime resolves, or a test that mounts none - is a list nobody
 * has read.
 */
export function useKnownHostIds(): ReadonlyArray<string> | null {
  const directory = useHostBinding()?.directory ?? null;
  const subscribe = useCallback(
    (callback: () => void) => {
      if (directory === null) return () => undefined;
      const subscription = directory.onChange(() => {
        callback();
      });
      return () => {
        subscription.dispose();
      };
    },
    [directory],
  );
  const getSnapshot = useCallback(
    () => directory?.knownHostIds()?.join("\n") ?? null,
    [directory],
  );
  const key = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return useMemo(
    () => (key === null ? null : key.split("\n").filter((id) => id !== "")),
    [key],
  );
}
