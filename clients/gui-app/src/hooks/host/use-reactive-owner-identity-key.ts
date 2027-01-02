import { useCallback, useRef, useSyncExternalStore } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  hostDirectoryEntryEquals,
  subscribeAnyHostRowChanged,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import { useHeldHostEntry } from "@/hooks/host/use-held-host-entry";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { connectionIdentity } from "@/lib/host/transport-key";

/**
 * Reactively projects the identity of the connection ({@link connectionIdentity})
 * for the "default host" scope from a `HostClient`'s live active host +
 * signed-in user - `null` until both are known.
 *
 * Subscribes through the connection registry, on the same schedule and for the
 * same reason as `useReactiveHostReadiness`: a computer that registered again
 * under the same `hostId` is a ROW change, so it is observed the same way a
 * genuine host move is instead of waiting for an unrelated re-render to pick up
 * the fresh identity.
 *
 * While the directory withholds the computer, its last identity stays: nothing
 * said the connection ended.
 *
 * Any host row can wake the hook. Recheck the client's host even when
 * it differs from the current selection.
 */
export function useReactiveOwnerIdentityKey<
  Registry extends VersionedRpcRegistry,
>(client: HostClient<Registry> | null): string | null {
  const userId = useRequestContextUserId(client);
  const cacheRef = useRef<HostDirectoryEntry | null>(null);
  const subscribe = useCallback((callback: () => void) => {
    return subscribeAnyHostRowChanged(callback);
  }, []);
  // The same row can come as a new object on every read.
  const getSnapshot = useCallback(() => {
    const next = client?.getActiveHost() ?? null;
    if (!hostDirectoryEntryEquals(cacheRef.current, next))
      cacheRef.current = next;
    return cacheRef.current;
  }, [client]);
  const entry = useHeldHostEntry(
    useSyncExternalStore(subscribe, getSnapshot, () => null),
    userId,
  );
  return entry === null || entry.withheld === true || userId === null
    ? null
    : connectionIdentity(entry, userId);
}
