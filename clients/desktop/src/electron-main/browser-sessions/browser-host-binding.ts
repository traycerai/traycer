import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { sameHostStaticKey } from "@traycer-clients/shared/host-client/host-key-pin";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { RemoteRegistration } from "@traycer-clients/shared/host-transport/remote/remote-registration";

// Keep the live admission on the exact projection. It must never travel as
// row data, or be recovered by host id after another login.
export const browserRegistrations = new WeakMap<
  HostDirectoryEntry,
  RemoteRegistration
>();

/**
 * What the directory says of a connection opened with `opened`:
 *  - `current`: new work may use it.
 *  - `held`: nothing ended it, but the row does not admit it now: withheld,
 *    malformed, or the computer's first post-quantum key. What is attached
 *    goes on. New work asks the directory again.
 *  - `ended`: removed, another owner, or another registration, key or address.
 */
export type BrowserTransportState = "current" | "held" | "ended";

export function browserTransportState(
  opened: HostDirectoryEntry,
  live: HostDirectoryEntry | null,
): BrowserTransportState {
  if (!isRemoteHostDirectoryEntry(opened))
    return live?.kind === opened.kind ? "current" : "ended";
  const admission = browserRegistrations.get(opened)?.admission;
  const status = admission?.status() ?? "current";
  if (status === "stale" || admission?.access() === false) return "ended";
  if (!live) return admission ? "held" : "ended";
  if (
    !isRemoteHostDirectoryEntry(live) ||
    opened.hostId !== live.hostId ||
    !sameBrowserOwner(opened, live) ||
    opened.websocketUrl !== live.websocketUrl ||
    opened.registrationRevision !== live.registrationRevision ||
    !sameHostStaticKey(opened.hostId, opened.publicKey, live.publicKey) ||
    (opened.pqPublicKey !== null && opened.pqPublicKey !== live.pqPublicKey)
  )
    return "ended";
  return opened.pqPublicKey === live.pqPublicKey ? "current" : "held";
}

/** The person or team, whatever its name is now. */
export function sameBrowserOwner(
  first: HostDirectoryEntry,
  second: HostDirectoryEntry,
): boolean {
  return (
    first.owner?.kind === second.owner?.kind &&
    first.owner?.id === second.owner?.id
  );
}
