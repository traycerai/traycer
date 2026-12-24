import { use, useCallback, useSyncExternalStore } from "react";
import { useStoreWithEqualityFn } from "zustand/traditional";
import type { ChatProgressRollup } from "@/components/chat/chat-progress-icon";
import {
  isChatRemoteDeleted,
  subscribeChatRemoteDeletion,
} from "@/components/epic-canvas/surface-host/remote-deleted-chat-registry";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import {
  readChatTileSurfaceMounted,
  readChatTileSurfaceOwner,
  subscribeChatTileSurface,
} from "@/lib/chats/chat-tile-surface-owner";
import {
  useExistingChatSessionHandle,
  useTileSessionAddress,
} from "@/lib/registries/chat-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { effectiveChatAccessVerdict } from "@/stores/chats/chat-session-store";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import {
  ThreadTabStatesContext,
  createThreadTabStatesStore,
  sameThreadTabState,
  type ThreadTabState,
} from "./bot-tab-state";

const EMPTY_THREAD_TAB_STATES_STORE = createThreadTabStatesStore();

/** Live-status eligibility and optional child-worker rollup for a thread tab. */
export interface ThreadTabStatus {
  readonly showsLiveStatus: boolean;
  readonly rollup: ChatProgressRollup | null;
}

/**
 * Live-status eligibility and rolled-up child-worker status for a thread's
 * desktop canvas tab, gated by the same live-chat ownership, powers,
 * session-access, remote-deletion, and host-reachability checks that guard a
 * bot's tab mark.
 *
 * `showsLiveStatus` is returned separately from `rollup` so a thread tab that
 * fails those guards withholds both its child-worker rollup and its own
 * running/notification indicators (including on idle or read-only threads
 * absent from the sparse rollup map).
 */
export function useThreadTabStatus(
  epicId: string,
  tile: EpicArtifactRef,
): ThreadTabStatus {
  const store = use(ThreadTabStatesContext);
  const state = useStoreWithEqualityFn(
    store ?? EMPTY_THREAD_TAB_STATES_STORE,
    (states): ThreadTabState | null =>
      store === null ? null : (states.get(tile.id) ?? null),
    sameThreadTabState,
  );
  const target = useTabLiveChatTarget(tile, state);
  const showsLiveStatus = useTabShowsOwnLiveChat(epicId, tile, target);
  if (!showsLiveStatus) {
    return { showsLiveStatus: false, rollup: null };
  }
  return {
    showsLiveStatus: true,
    rollup:
      state === null
        ? null
        : {
            activity: state.activity,
            needsYou: state.needsYou,
            failed: state.workerFailedHostIds.includes(tile.hostId),
          },
  };
}

/**
 * The host and owner a chat tab's live status is read under: its row's
 * sparse tab state where it has one, else the task's live, unarchived chat
 * row, so an idle chat absent from the sparse map is still checked; `null`
 * for a chat the task does not list live.
 */
export function useTabLiveChatTarget(
  tile: EpicArtifactRef,
  state: {
    readonly hostId: string | null;
    readonly ownerUserId: string | null;
  } | null,
): {
  readonly hostId: string | null;
  readonly ownerUserId: string | null;
} | null {
  const rowPresent = useMaybeEpicStore(
    (epicState) => Object.hasOwn(epicState.chats.byId, tile.id),
    false,
  );
  const rowArchived = useMaybeEpicStore(
    (epicState) =>
      Object.hasOwn(epicState.chats.byId, tile.id) &&
      epicState.chats.byId[tile.id].archivedAt !== null,
    false,
  );
  const rowHostId = useMaybeEpicStore(
    (epicState) =>
      Object.hasOwn(epicState.chats.byId, tile.id)
        ? epicState.chats.byId[tile.id].hostId
        : null,
    null,
  );
  const rowOwnerUserId = useMaybeEpicStore(
    (epicState) =>
      Object.hasOwn(epicState.chats.byId, tile.id)
        ? epicState.chats.byId[tile.id].userId
        : null,
    null,
  );
  if (state !== null) return state;
  if (rowPresent && !rowArchived) {
    return { hostId: rowHostId, ownerUserId: rowOwnerUserId };
  }
  return null;
}

/**
 * Whether the tab draws the viewer's own live, steerable chat of the row
 * that gave `state`, so its mark is never more than the tab shows:
 *
 * - the tile's chat is the row's chat by owner ({@link tileOwnerIsRows});
 * - the row does not say it is read-only or set aside;
 * - the session the tile selected, when one is open, is not a read-only pool
 *   copy and does not know the viewer as anything but the owner (unknown
 *   access stays neutral);
 * - the tile has not taken a published copy, a deletion or a revocation
 *   inline in place of the live chat;
 * - the host the tab is bound to is in reach, without which the tab shows
 *   the chat's copy.
 */
export function useTabShowsOwnLiveChat(
  epicId: string,
  tile: EpicArtifactRef,
  state: {
    readonly hostId: string | null;
    readonly ownerUserId: string | null;
  } | null,
): boolean {
  const viewer = useAuthStore((auth) => auth.profile?.userId ?? null);
  const mounted = useSyncExternalStore(subscribeChatTileSurface, () =>
    readChatTileSurfaceMounted(tile.instanceId),
  );
  const mountedOwner = useSyncExternalStore(subscribeChatTileSurface, () =>
    readChatTileSurfaceOwner({
      epicId,
      chatId: tile.id,
      hostId: tile.hostId,
      instanceId: tile.instanceId,
      ownerUserId: tile.ownerUserId,
    }),
  );
  const tag = tile.ownerUserId ?? null;
  const powers = useChatRowPowers(
    tile.id,
    state === null ? tile.hostId : state.hostId,
  );
  // The session the tile last selected; a tile opened for an owner selects
  // its own, and none is read before it does.
  const selected = useTileSessionAddress(tile.instanceId);
  const session = useExistingChatSessionHandle(
    epicId,
    selected ?? tile.id,
    selected === null && tag !== null ? null : tile.hostId,
  );
  const subscribeSession = useCallback(
    (listener: () => void) =>
      session === null ? () => undefined : session.store.subscribe(listener),
    [session],
  );
  const sessionReadOnly = useSyncExternalStore(subscribeSession, () => {
    if (session === null) return false;
    const verdict = effectiveChatAccessVerdict(session.store.getState());
    return verdict.kind !== "pending" && verdict.kind !== "allowed";
  });
  const takenInline = useSyncExternalStore(subscribeChatRemoteDeletion, () =>
    isChatRemoteDeleted(tile.instanceId),
  );
  const reachability = useHostReachability(tile.hostId);
  if (state === null) return false;
  return (
    tileOwnerIsRows({
      mounted,
      mountedOwner,
      tag,
      rowOwner: state.ownerUserId,
      viewer,
    }) &&
    powers === "full" &&
    !sessionReadOnly &&
    !takenInline &&
    reachability.status !== "unreachable"
  );
}

/**
 * Whether the chat a tab draws is the chat of the row that gave its state, by
 * owner. Where the tile's body is mounted, the owner it is shown for decides:
 * it must equal the row's owner, or, for a row that names no owner, confirm
 * the tile's own tag; while it is not yet established the tab claims nothing.
 * Where no body is mounted, a tagged tile's tag must equal the row's owner,
 * and an untagged tile, the viewer's own chat by construction, shows only a
 * row the viewer owns. Known gap: an unmounted, untagged tab whose row is the
 * viewer's personal chat, while the tab would mount a team chat of the same
 * host and id, shows the personal row's state until it is mounted.
 */
function tileOwnerIsRows(input: {
  readonly mounted: boolean;
  readonly mountedOwner: string | null;
  readonly tag: string | null;
  readonly rowOwner: string | null;
  readonly viewer: string | null;
}): boolean {
  const { mountedOwner, tag, rowOwner } = input;
  if (input.mounted) {
    if (mountedOwner === null) return false;
    return rowOwner === null ? mountedOwner === tag : mountedOwner === rowOwner;
  }
  if (tag !== null) return tag === rowOwner;
  return rowOwner !== null && rowOwner === input.viewer;
}
