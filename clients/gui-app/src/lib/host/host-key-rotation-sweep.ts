import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { admittedHostKeyIdentity } from "@traycer-clients/shared/host-client/host-key-pin";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";

/**
 * A new remote key under the same host id signals a rebuild. Sweep the
 * old machine's cached queries when the directory reports the change.
 *
 * ## Why this exists again
 *
 * Registry row changes trigger React reads without clearing queries.
 * A fresh dial emits no recovery signal either. WsStreamClient reports
 * recovery on reopen after a drop, a pong after a stall or a wake reply.
 * HostClient.invalidateHostScopeAfterKeyRotation spares harness catalogs
 * and cloud epic-tasks history. Force-refetching that history can drop
 * optimistically inserted local-first epics.
 *
 * ## Why the DIRECTORY, and not the connection registry
 *
 * Registry entries expire HOST_CONNECTION_LINGER_MS after the last
 * holder releases them. The directory emits all entries, including
 * inactive hosts whose cached queries can outlive the connection.
 *
 * ## What it still cannot see, stated rather than implied
 *
 * Local hosts lack public keys. The first sighting sets a baseline,
 * so rotations while the app was closed go unseen, with an empty
 * in-memory cache at launch. Rotating back between refreshes leaves
 * no difference and can leave stale queries.
 *
 * A fresh subscription also misses changes across a provider remount
 * or StrictMode double mount. Keep the baseline on the watcher so it
 * cannot outlive its directory.
 */
export function buildHostKeyRotationSweep(deps: {
  /** Invalidates one host's query scope. Announcing forms need not apply. */
  readonly sweepHostScope: (hostId: string) => void;
}): (entries: readonly HostDirectoryEntry[]) => void {
  /**
   * Keep one key per remote host even across failed fetches, auth refresh
   * or sign-out. Otherwise a rotation during absence looks like a first
   * sighting. setRequestContext separately invalidates every host scope
   * on identity changes.
   */
  const lastKeyByHost = new Map<string, string>();
  return (entries) => {
    for (const entry of entries) {
      if (!isRemoteHostDirectoryEntry(entry)) {
        continue;
      }
      const previous = lastKeyByHost.get(entry.hostId);
      const key = admittedHostKeyIdentity(
        entry.hostId,
        entry.publicKey,
        entry.pqPublicKey,
      );
      lastKeyByHost.set(entry.hostId, key);
      if (previous === undefined || previous === key) {
        continue;
      }
      deps.sweepHostScope(entry.hostId);
    }
  };
}
