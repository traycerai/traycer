import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { sameHostStaticKey } from "@traycer-clients/shared/host-client/host-key-pin";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { localStreamOwnerIdentity } from "@traycer-clients/shared/host-transport/local-stream-owner-identity";
import { getHostBindingSnapshot } from "@/lib/host/runtime";

const SEPARATOR = "\u0000";

/**
 * The access what a person opens on `hostId` belongs to now. It changes once
 * that access ended, even when the same computer comes back to the same owner.
 */
export function hostAccessOf(hostId: string): number | null {
  return getHostBindingSnapshot()?.directory.accessOf?.(hostId) ?? null;
}

/**
 * Whose open work a session on a computer is: the person, the computer, its
 * owner and the access they have to it. Never the connection, whose keys,
 * address and registration can change under work that stays.
 */
export function openSessionScope(
  entry: HostDirectoryEntry | null,
  userId: string | null,
  access: number | null,
): string | null {
  if (entry === null || userId === null) return null;
  if (!isRemoteHostDirectoryEntry(entry))
    return localStreamOwnerIdentity(entry.hostId, userId);
  return [
    "remote",
    entry.hostId,
    userId,
    entry.owner?.kind ?? "",
    entry.owner?.id ?? "",
    access ?? "",
  ].join(SEPARATOR);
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
  const samePeer =
    opened.registrationRevision === row.registrationRevision &&
    opened.websocketUrl === row.websocketUrl &&
    sameHostStaticKey(row.hostId, opened.publicKey, row.publicKey);
  if (samePeer && opened.pqPublicKey === row.pqPublicKey) return;
  if (samePeer && opened.pqPublicKey === null && isAttached()) return;
  openedRows.set(session, row);
  reopen();
}
