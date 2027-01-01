import { useCallback, useSyncExternalStore } from "react";
import { subscribeHostRowChanged } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useHeldHostEntry } from "@/hooks/host/use-held-host-entry";
import {
  hostAccessOf,
  openSessionScope,
} from "@/lib/host/open-session-connection";

/** What open work on a computer is bound to: its row, and whose work it is. */
export function useOpenSessionPeer(
  live: HostDirectoryEntry | null,
  userId: string | null,
): {
  readonly entry: HostDirectoryEntry | null;
  readonly scope: string | null;
  readonly access: number | null;
} {
  const entry = useHeldHostEntry(live, userId);
  const hostId = entry?.hostId ?? null;
  const access = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        hostId === null
          ? () => undefined
          : subscribeHostRowChanged(hostId, listener),
      [hostId],
    ),
    () => (hostId === null ? null : hostAccessOf(hostId)),
  );
  return { entry, scope: openSessionScope(entry, userId, access), access };
}
