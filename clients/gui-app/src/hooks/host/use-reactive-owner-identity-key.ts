import { useCallback, useState, useSyncExternalStore } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { subscribeAnyHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import {
  openSessionScope,
  remoteAwareOwnerIdentityKey,
} from "@/lib/host/transport-key";

/**
 * Reactively projects the canonical remote-aware owner identity (R-1) for the
 * "default host" scope from a `HostClient`'s live active host + signed-in
 * user - `null` until both are known.
 *
 * Subscribes through the connection registry, on the same schedule and for the
 * same reason as `useReactiveHostReadiness`: a same-`hostId` public-key
 * rotation (re-enrollment / corruption recovery - R-1) is a ROW change, so it
 * is observed the same way a genuine host move is instead of waiting for an
 * unrelated re-render to pick up the fresh key.
 *
 * While the directory withholds the computer, the identity it had stays as long
 * as its owner and this person's access do: nothing said the work ended.
 *
 * Any host row can wake the hook. Recheck the client's host even when
 * it differs from the current selection.
 */
export function useReactiveOwnerIdentityKey<
  Registry extends VersionedRpcRegistry,
>(client: HostClient<Registry> | null): string | null {
  const subscribe = useCallback((callback: () => void) => {
    return subscribeAnyHostRowChanged(callback);
  }, []);
  const identity = useSyncExternalStore(
    subscribe,
    useCallback(() => readOwnerIdentityKey(client), [client]),
    () => null,
  );
  const withheldScope = useSyncExternalStore(
    subscribe,
    useCallback(() => readWithheldScope(client), [client]),
    () => null,
  );
  const scope = useSyncExternalStore(
    subscribe,
    useCallback(() => readScope(client), [client]),
    () => null,
  );
  const [held, setHeld] = useState({ identity, scope });
  if (
    withheldScope === null &&
    (held.identity !== identity || held.scope !== scope)
  )
    setHeld({ identity, scope });
  return withheldScope !== null && withheldScope === held.scope
    ? held.identity
    : identity;
}

function readOwnerIdentityKey<Registry extends VersionedRpcRegistry>(
  client: HostClient<Registry> | null,
): string | null {
  return remoteAwareOwnerIdentityKey(
    client?.getActiveHost() ?? null,
    client?.getRequestContextUserId() ?? null,
  );
}

/** Whose work on which computer this is, without the connection. */
function readScope<Registry extends VersionedRpcRegistry>(
  client: HostClient<Registry> | null,
): string | null {
  return openSessionScope(
    client?.getActiveHost() ?? null,
    client?.getRequestContextUserId() ?? null,
  );
}

function readWithheldScope<Registry extends VersionedRpcRegistry>(
  client: HostClient<Registry> | null,
): string | null {
  return client?.getActiveHost()?.withheld === true ? readScope(client) : null;
}
