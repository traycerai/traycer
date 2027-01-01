import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { sameHostStaticKey } from "@traycer-clients/shared/host-client/host-key-pin";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { getHostBindingSnapshot } from "@/lib/host/runtime";

/**
 * The access what a person opens on `hostId` belongs to now. It changes once
 * that access ended, even when the same computer comes back to the same owner.
 */
export function hostAccessOf(hostId: string): number | null {
  return getHostBindingSnapshot()?.directory.accessOf?.(hostId) ?? null;
}

const openedRows = new WeakMap<object, HostDirectoryEntry>();

/** Notes the row `session` was opened on, once. */
export function noteOpenedRow(
  session: object,
  row: HostDirectoryEntry | null,
): void {
  if (row !== null && !openedRows.has(session)) openedRows.set(session, row);
}

/**
 * Opens `session` again, once, when its computer registered again or moved to
 * another key or relay address. A first post-quantum key alone leaves what is
 * attached alone: the session takes it when it is next not attached.
 */
export function followComputer(
  session: object,
  row: HostDirectoryEntry,
  isAttached: () => boolean,
  reopen: () => void,
): void {
  const opened = openedRows.get(session);
  if (
    opened === undefined ||
    !isRemoteHostDirectoryEntry(opened) ||
    !isRemoteHostDirectoryEntry(row)
  )
    return;
  const samePeer = sameRegisteredPeer(opened, row);
  if (samePeer && opened.pqPublicKey === row.pqPublicKey) return;
  if (samePeer && opened.pqPublicKey === null && isAttached()) return;
  openedRows.set(session, row);
  reopen();
}

function sameRegisteredPeer(
  a: RemoteHostDirectoryEntry,
  b: RemoteHostDirectoryEntry,
): boolean {
  return (
    a.registrationRevision === b.registrationRevision &&
    a.websocketUrl === b.websocketUrl &&
    sameHostStaticKey(a.hostId, a.publicKey, b.publicKey)
  );
}

/**
 * Whether the connection opened on `row` closed because its computer was
 * replaced under the same access. The transport can learn that before the
 * listing does, so a close alone never says the work on it is gone.
 */
export function wasReplaced(row: HostDirectoryEntry | null): boolean {
  const directory = getHostBindingSnapshot()?.directory;
  if (!directory || row === null || !isRemoteHostDirectoryEntry(row))
    return false;
  if (hostAccessOf(row.hostId) !== (row.access ?? null)) return false;
  const live = directory.findById(row.hostId);
  return (
    (live !== null &&
      isRemoteHostDirectoryEntry(live) &&
      !(
        sameRegisteredPeer(row, live) && row.pqPublicKey === live.pqPublicKey
      )) ||
    directory.hasMovedOn(row)
  );
}
