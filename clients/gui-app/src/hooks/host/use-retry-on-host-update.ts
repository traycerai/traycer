import { useEffect, useEffectEvent, useReducer, useRef, useState } from "react";
import {
  readHostDirectoryEntry,
  subscribeHostRowChanged,
} from "@traycer-clients/shared/host-client/host-connection-registry";

interface HostVersions {
  known: string | null;
  attempted: string | null;
}

/**
 * Retries a stopped stream once under a different host version. Read the
 * stopped state after commit so a batched close and row change can agree.
 */
export function useRetryOnHostUpdate(
  hostId: string | null,
  isStopped: () => boolean,
): number {
  const [retries, setRetries] = useState(0);
  const [, renderVersionChange] = useReducer((count: number) => count + 1, 0);
  const versions = useRef<HostVersions>({ known: null, attempted: null });
  const retryIfStopped = useEffectEvent(() => {
    const current = versions.current;
    if (
      current.known === null ||
      current.attempted === current.known ||
      !isStopped()
    ) {
      return;
    }
    current.attempted = current.known;
    setRetries((count) => count + 1);
  });

  useEffect(() => {
    const initialVersion =
      hostId === null
        ? null
        : (readHostDirectoryEntry(hostId)?.version ?? null);
    const current = { known: initialVersion, attempted: initialVersion };
    versions.current = current;
    if (hostId === null) return;
    return subscribeHostRowChanged(hostId, () => {
      // A missing row doesn't erase the last version we heard from this host.
      const version = readHostDirectoryEntry(hostId)?.version ?? null;
      if (version === null || version === current.known) return;
      current.known = version;
      renderVersionChange();
    });
  }, [hostId]);

  useEffect(() => {
    retryIfStopped();
  });

  return retries;
}
