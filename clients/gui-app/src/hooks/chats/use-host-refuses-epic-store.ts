import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { HOST_OLDER_THAN_DATA_FATAL_CODE } from "@traycer/protocol/host/store-formats";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  readHostDirectoryEntry,
  subscribeHostRowChanged,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  clearHostOlderThanDataRefusal,
  hostOlderThanDataRefusalKey,
  hostRefusesEpicStore,
  readHostOlderThanDataRefusalVersion,
  recordHostOlderThanDataRefusal,
  subscribeHostOlderThanDataRefusal,
} from "@/lib/chats/host-older-than-data-refusals";
import { appLogger } from "@/lib/logger";

/**
 * Whether `hostId`, as the build the directory currently reports, is known to
 * refuse `epicId`'s chat store (`HOST_OLDER_THAN_DATA`).
 *
 * The open-decision half of `host-older-than-data-refusals.ts`: read by the
 * surfaces that mint a chat's tile ref so a chat on a reachable-but-too-old
 * host opens its published copy the way an unreachable owner's does. Reads
 * the directory's version for the host so an in-place upgrade, which keeps
 * the `hostId`, retires the verdict on its own.
 *
 * ## Why it reads the shared connection registry and not a directory hook
 *
 * Sidebar rows must work without a runtime provider or host binding. The
 * registry returns null without an installed source, and its per-host
 * subscription wakes the row only for changes to its own host.
 *
 * Both subscriptions are keyed to this row's own pair, the snapshot is a
 * primitive, and nothing is allocated per render, which is what keeps an
 * untouched row still when some other epic's verdict moves.
 *
 * `null` host answers `false`: a chat with no persisted owner has no host to
 * have refused anything, and the predicate downstream already keeps such rows
 * on the live fallback.
 */
export function useHostRefusesEpicStore(
  hostId: string | null,
  epicId: string,
): boolean {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (hostId === null) return () => undefined;
      const unsubscribeRefusal = subscribeHostOlderThanDataRefusal(
        hostId,
        epicId,
        listener,
      );
      const unsubscribeRow = subscribeHostRowChanged(hostId, listener);
      return () => {
        unsubscribeRefusal();
        unsubscribeRow();
      };
    },
    [hostId, epicId],
  );
  const getSnapshot = useCallback(
    () => readHostRefusesEpicStore(hostId, epicId),
    [hostId, epicId],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * {@link useHostRefusesEpicStore}'s answer read once, for an open decision
 * made outside a render: a seed or an opener that mints tile refs for chats
 * it holds no row component for.
 */
export function readHostRefusesEpicStore(
  hostId: string | null,
  epicId: string,
): boolean {
  if (hostId === null) return false;
  return hostRefusesEpicStore({
    hostId,
    epicId,
    hostVersion: readHostDirectoryEntry(hostId)?.version ?? null,
  });
}

// A warm store keeps the close object across reader unmounts. Share its
// observation between readers so a remount cannot attribute it to a new build.
const observedRefusals = new WeakMap<
  FatalErrorDetails,
  Map<string, Set<string | null>>
>();

function observeRefusal(input: {
  readonly fatalClose: FatalErrorDetails;
  readonly hostId: string;
  readonly epicId: string;
  readonly hostVersion: string | null;
  readonly retry: () => boolean | void;
}): void {
  const { fatalClose, hostId, epicId, hostVersion, retry } = input;
  const key = hostOlderThanDataRefusalKey(hostId, epicId);
  const scopes =
    observedRefusals.get(fatalClose) ?? new Map<string, Set<string | null>>();
  let versions = scopes.get(key);
  if (versions === undefined) {
    const refusedVersion = readHostOlderThanDataRefusalVersion(fatalClose);
    versions = new Set([
      refusedVersion === undefined ? hostVersion : refusedVersion,
    ]);
    scopes.set(key, versions);
    observedRefusals.set(fatalClose, scopes);
    if (refusedVersion === undefined) {
      recordHostOlderThanDataRefusal({
        hostId,
        epicId,
        hostVersion,
        now: Date.now(),
      });
    }
  }
  if (versions.has(hostVersion)) return;
  // Claim the build before retrying. More than one surface can see this close.
  versions.add(hostVersion);
  let started = false;
  try {
    started = retry() !== false;
  } catch (cause) {
    appLogger.error(
      "[chat] Owner retry after upgrade failed",
      { hostId, epicId },
      cause,
    );
  } finally {
    if (!started) versions.delete(hostVersion);
  }
}

/**
 * The recording half: fold what a LIVE chat session learned about its host
 * into the registry.
 *
 * Mounted by `ChatTileSessionView`, which serves BOTH the live tile and the
 * published copy - so it is `isLiveSession`, not the mounting itself, that
 * says whether anything here dialled the store and could have learned the
 * answer.
 *
 * On a live session: a fatal close carrying `HOST_OLDER_THAN_DATA` records the
 * refusal against the build the directory reports for the host; a landed
 * snapshot clears it, because a snapshot is the host proving it reads the file
 * now. When both are showing
 * at once - the chat had loaded, then the host was moved to an older build
 * and closed it - the close wins, because it is the later fact. Each close is
 * recorded once: a directory version change re-runs the effect, and a close
 * the old build sent is not evidence about the new one.
 *
 * `hostVersion` is passed in rather than read here because the tile already
 * subscribes to its host's directory entry for the attachment scope, and a
 * second subscription to the same row would be a second render trigger for
 * one fact.
 */
export function useRecordHostOlderThanDataRefusal(input: {
  readonly hostId: string;
  readonly epicId: string;
  readonly hostVersion: string | null;
  readonly fatalClose: FatalErrorDetails | null;
  readonly snapshotLoaded: boolean;
  /**
   * Whether this surface is backed by a LIVE session that actually dialled
   * the store. `false` on a published copy, and the hook then does nothing at
   * all - it neither records nor clears.
   *
   * Published copies synthesize `snapshotLoaded` from the transcript. Clearing
   * on that signal would send the next open back to a failing live session,
   * or clear the wrong refusal when the tab host differs from the owner.
   */
  readonly isLiveSession: boolean;
  readonly servingHostId?: string | undefined;
  /**
   * The session's own `retry()`. Called when the directory's version for the
   * host moves while a refusal close is showing - see the effect for why the
   * client asks the host again instead of guessing what the move meant.
   */
  readonly retry: () => boolean | void;
}): void {
  const {
    hostId,
    epicId,
    hostVersion,
    fatalClose,
    snapshotLoaded,
    isLiveSession,
    servingHostId,
    retry,
  } = input;
  // Whether the previous pass saw a loaded snapshot. The clear arm is
  // edge-triggered too: it fires for a snapshot that LANDED (or was already
  // loaded when this hook first ran), never for a `hostVersion` change under a
  // snapshot that has merely stayed loaded since before the host moved builds.
  // That sibling tile - loaded before the swap, never closed - would otherwise
  // clear the epic's refusal on the version move while the refused tile beside
  // it is still refused.
  const sawSnapshotRef = useRef(false);
  useEffect(() => {
    // A published transcript cannot supply evidence about its source host.
    if (!isLiveSession || servingHostId === POOL_HOST_ID) return;
    // A close keeps snapshotLoaded for readability. The newer version refusal
    // takes precedence. Retry clears both before the next live snapshot.
    if (fatalClose?.code === HOST_OLDER_THAN_DATA_FATAL_CODE) {
      sawSnapshotRef.current = false;
      observeRefusal({ fatalClose, hostId, epicId, hostVersion, retry });
      return;
    }
    const snapshotLanded = snapshotLoaded && !sawSnapshotRef.current;
    sawSnapshotRef.current = snapshotLoaded;
    if (snapshotLanded) {
      clearHostOlderThanDataRefusal({ hostId, epicId });
    }
  }, [
    hostId,
    epicId,
    hostVersion,
    fatalClose,
    snapshotLoaded,
    isLiveSession,
    servingHostId,
    retry,
  ]);
}
