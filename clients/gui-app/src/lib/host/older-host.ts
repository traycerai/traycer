import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  MINIMUM_HOST_VERSION,
  hostDirectoryEntryNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  getNegotiatedHostMethodVersion,
  getNegotiatedHostMethods,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

/**
 * A call every host on the 2.0 line serves, as part of a complete handshake:
 * the record listing this app reads a task's chats with. A host far newer
 * than this app answers with the frozen status-only floor alone
 * (`status-only-floor.ts`), which does not have it; a host not connected yet
 * has no answer at all. Only calls are negotiated at a connection: a stream,
 * such as the status lane, is negotiated when it opens, so no stream name
 * can stand for a complete handshake.
 */
const FULL_HANDSHAKE_METHOD = "epic.listChatRecords";

/** Served by a host that labels its chats (`epic.retryChatMigration`). */
const CHAT_LABELS_METHOD = "epic.retryChatMigration";

/**
 * The record listing's first minor that states each chat's transfer
 * watermark. A host that serves it serves the record stream's `@1.12` too.
 */
const WATERMARKED_LIST_MINOR = 13;

/**
 * Whether `hostId`'s last complete handshake in this app run showed a Traycer
 * that does not label its chats, or does not state their transfer watermarks,
 * without which this app records none of them: an older one. `false` while
 * nothing is known of it, or when what is known is not a complete handshake.
 */
export function hostRunsOlderTraycer(hostId: string): boolean {
  if (hostId === POOL_HOST_ID) return false;
  const methods = getNegotiatedHostMethods(hostId);
  if (methods === null || !methods.has(FULL_HANDSHAKE_METHOD)) return false;
  if (!methods.has(CHAT_LABELS_METHOD)) return true;
  const list = getNegotiatedHostMethodVersion(hostId, FULL_HANDSHAKE_METHOD);
  return (
    list !== null && list.major === 1 && list.minor < WATERMARKED_LIST_MINOR
  );
}

/**
 * {@link hostRunsOlderTraycer} where `hostId` has answered with a complete
 * handshake in this app run, `null` where it has not and so says nothing.
 */
export function hostHandshakeSaysOlder(hostId: string): boolean | null {
  if (getNegotiatedHostMethods(hostId)?.has(FULL_HANDSHAKE_METHOD) !== true)
    return null;
  return hostRunsOlderTraycer(hostId);
}

/**
 * Whether nothing can be started on `hostId` from here until its Traycer is
 * updated: {@link hostRunsOlderTraycer}, or {@link hostIsTooOldToConnect}. A
 * sandbox that is not awake never needs it, whatever its last handshake
 * showed: waking it updates it.
 */
export function hostNeedsUpdateToStart(hostId: string): boolean {
  const entry = readHostDirectoryEntry(hostId);
  if (entry !== null && isSandboxNotAwake(entry)) return false;
  return hostRunsOlderTraycer(hostId) || hostIsTooOldToConnect(hostId);
}

/**
 * Whether `hostId`, with no complete handshake, last reported a version this
 * app no longer connects to. Such a computer is refused before any handshake,
 * so the handshake alone never speaks for it, and nothing can be read from it.
 * A complete handshake wins over the report, which can lag an update.
 */
export function hostIsTooOldToConnect(hostId: string): boolean {
  if (hostId === POOL_HOST_ID) return false;
  if (getNegotiatedHostMethods(hostId)?.has(FULL_HANDSHAKE_METHOD) === true)
    return false;
  const entry = readHostDirectoryEntry(hostId);
  return (
    entry !== null &&
    !isSandboxNotAwake(entry) &&
    hostDirectoryEntryNeedsUpdate(entry, MINIMUM_HOST_VERSION)
  );
}

/** A sandbox that is not awake updates once it is woken, as starting there does. */
function isSandboxNotAwake(entry: HostDirectoryEntry): boolean {
  return (
    isRemoteHostDirectoryEntry(entry) &&
    entry.sandbox !== null &&
    entry.sandbox.state !== "awake"
  );
}
