import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostOwner } from "@/hooks/sandboxes/use-on-team-sandbox";
import { useCallback, useSyncExternalStore } from "react";
import {
  draftPlaceKindFor,
  subscribeDraftPlace,
} from "@/lib/drafts/draft-place-kind";
import { usePoolViewerClient } from "@/hooks/host/use-pool-viewer-client";

/**
 * Who serves the drafts for `hostId`: that computer, on `computerClient`, or
 * the pool while they are kept in the cloud, whether the computer runs or not.
 */
export function useDraftPlacePeer(
  hostId: string | null,
  computerClient: HostClient<HostRpcRegistry> | null,
): {
  readonly peerHostId: string | null;
  readonly client: HostClient<HostRpcRegistry> | null;
} {
  const owner = useHostOwner(hostId);
  const pool = usePoolViewerClient();
  const subscribe = useCallback(
    (notify: () => void) =>
      hostId === null || owner !== null
        ? () => undefined
        : subscribeDraftPlace(hostId, notify),
    [hostId, owner],
  );
  const place = useSyncExternalStore(subscribe, () =>
    hostId === null ? null : draftPlaceKindFor(hostId, owner),
  );
  return place === "cloud"
    ? { peerHostId: POOL_HOST_ID, client: pool.client }
    : { peerHostId: hostId, client: computerClient };
}
