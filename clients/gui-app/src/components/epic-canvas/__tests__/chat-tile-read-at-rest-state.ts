// What the mocked `@/lib/host` binding reads. Import-free at runtime: the
// `vi.mock` factories load this while `@/lib/host` itself is still loading,
// and a factory that waited on a module importing `@/lib/host` would never
// finish.
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostRpcRegistry } from "@traycer/protocol/host";

export const readAtRestState: {
  peers: { readonly spine: HostClient<HostRpcRegistry> } | null;
} = { peers: null };

/** The host the tile under test is bound to; `null` is the chat's computer. */
export const tabHostState: { hostId: string | null } = { hostId: null };

/** The host directory as the reachability reading sees it. */
export interface DirectoryReading {
  readonly entries: readonly HostDirectoryEntry[] | undefined;
  readonly loading: boolean;
}

export const directoryState: { reading: DirectoryReading } = {
  reading: { entries: undefined, loading: true },
};

const directoryListeners = new Set<() => void>();

/** Subscribes the mocked reading the way the real one is: a new reading redraws its readers. */
export function subscribeDirectoryReading(listener: () => void): () => void {
  directoryListeners.add(listener);
  return () => {
    directoryListeners.delete(listener);
  };
}

export function publishDirectoryReading(reading: DirectoryReading): void {
  directoryState.reading = reading;
  for (const listener of directoryListeners) listener();
}

export function requireSpine(): HostClient<HostRpcRegistry> {
  if (readAtRestState.peers === null) throw new Error("No peers mounted");
  return readAtRestState.peers.spine;
}
