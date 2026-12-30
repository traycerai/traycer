import { useCallback, useSyncExternalStore } from "react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { useHostBinding, type HostDirectoryService } from "@/lib/host";
import { connectsOnItsOwn } from "@/lib/host/own-computer";
import { isWebApp } from "@/lib/mobile-app";

function isSandboxEntry(entry: HostDirectoryEntry): boolean {
  return isRemoteHostDirectoryEntry(entry) && entry.sandbox !== null;
}

/**
 * Whether the signed-in person's list of computers is complete and holds none
 * the app may use by itself: only sandboxes, a team's computers, or nothing.
 */
export function listsNoOwnComputer(
  directory: Pick<HostDirectoryService, "hasSettledFleet" | "snapshot">,
): boolean {
  return (
    directory.hasSettledFleet() &&
    !directory.snapshot().some((entry) =>
      connectsOnItsOwn({
        kind: isSandboxEntry(entry) ? "sandbox" : null,
        isLocalMachine: entry.kind === "local",
        item: null,
        entry,
      }),
    )
  );
}

/** {@link listsNoOwnComputer} on the website; `false` in every other shell. */
export function useNoOwnComputer(): boolean {
  const binding = useHostBinding();
  const directory = isWebApp() && binding !== null ? binding.directory : null;
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (directory === null) return () => undefined;
      const subscription = directory.onChange(onChange);
      return () => subscription.dispose();
    },
    [directory],
  );
  const read = (): boolean =>
    directory !== null && listsNoOwnComputer(directory);
  return useSyncExternalStore(subscribe, read, read);
}
