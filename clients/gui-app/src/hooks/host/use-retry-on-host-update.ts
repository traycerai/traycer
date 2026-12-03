import { useEffect, useEffectEvent, useState } from "react";
import {
  readHostDirectoryEntry,
  subscribeHostRowChanged,
} from "@traycer-clients/shared/host-client/host-connection-registry";

/**
 * Counts the changes of a host's version that found a stream to it stopped. As
 * a dependency of the effect that subscribes, it retries what an older host
 * refused once that host reports another version.
 *
 * The stream client outlives a version change, so nothing else does. A live
 * stream never counts one: a row that moved is no reason to reopen it.
 */
export function useRetryOnHostUpdate(
  hostId: string | null,
  isStopped: () => boolean,
): number {
  const [retries, setRetries] = useState(0);
  const retryIfStopped = useEffectEvent(() => {
    if (isStopped()) setRetries((count) => count + 1);
  });
  useEffect(() => {
    if (hostId === null) return;
    // Kept while the row is gone: one that returns as it was is no update.
    let knownVersion = readHostDirectoryEntry(hostId)?.version ?? null;
    return subscribeHostRowChanged(hostId, () => {
      const version = readHostDirectoryEntry(hostId)?.version ?? null;
      if (version === null || version === knownVersion) return;
      knownVersion = version;
      retryIfStopped();
    });
  }, [hostId]);
  return retries;
}
