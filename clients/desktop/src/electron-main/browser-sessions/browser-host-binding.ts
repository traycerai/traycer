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

export function browserTransportCurrent(
  opened: HostDirectoryEntry,
  live: HostDirectoryEntry | null,
  attached: boolean,
): boolean {
  if (!isRemoteHostDirectoryEntry(opened)) return live?.kind === opened.kind;
  const admission = browserRegistrations.get(opened)?.admission;
  const status = admission?.status();
  if (status === "stale") return false;
  // A retained healthy leg may finish its work after the first K. A
  // reconnect or a new stream must use a fresh, fully admitted row.
  if (status === "first-k" && !attached) return false;
  if (!live) return attached && !!admission && admission.access();
  return (
    isRemoteHostDirectoryEntry(live) &&
    opened.hostId === live.hostId &&
    opened.websocketUrl === live.websocketUrl &&
    opened.registrationRevision === live.registrationRevision &&
    sameHostStaticKey(opened.hostId, opened.publicKey, live.publicKey) &&
    (opened.pqPublicKey === live.pqPublicKey ||
      (status === "first-k" && live.pqPublicKey !== null))
  );
}
