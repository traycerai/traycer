import { use, useCallback, useSyncExternalStore, type ReactNode } from "react";
import type { StoreApi } from "zustand/vanilla";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { useEpicNodeIconTone } from "@/components/epic-canvas/use-epic-node-icon-tone";
import {
  APPROVAL_TONE,
  FAILURE_TONE,
  INTERVIEW_TONE,
  type IndicatorTone,
} from "@/components/notifications/notification-indicator-tones";
import { StatusGlyph } from "@/components/notifications/status-glyph";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import {
  readChatTileSurfaceMounted,
  readChatTileSurfaceOwner,
  subscribeChatTileSurface,
} from "@/lib/chats/chat-tile-surface-owner";
import { useOpenEpicId } from "@/lib/epic-selectors";
import {
  useExistingChatSessionHandle,
  useTileSessionAddress,
} from "@/lib/registries/chat-session-registry";
import {
  isChatRemoteDeleted,
  subscribeChatRemoteDeletion,
} from "@/components/epic-canvas/surface-host/remote-deleted-chat-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import { cn } from "@/lib/utils";
import {
  BotTabStatesContext,
  sameBotTabState,
  type BotTabMark,
  type BotTabState,
  type BotTabStates,
} from "./bot-tab-state";

const MARK_LABEL: Readonly<Record<BotTabMark, string>> = {
  failed: "Failed",
  reply: "Needs you",
  approval: "Needs you",
  working: "Working",
};

/** The tone each mark but Working draws, as a chat's tab drew it before. */
const MARK_TONE: Readonly<
  Record<Exclude<BotTabMark, "working">, IndicatorTone>
> = {
  failed: FAILURE_TONE,
  reply: INTERVIEW_TONE,
  approval: APPROVAL_TONE,
};

/**
 * A bot's mascot or a thread's glyph in a canvas tab, in a fixed box of its
 * own size whose lower-right corner wears the chat's mark, so the tab keeps
 * its width with or without one. Outside a desktop canvas the box holds the
 * mascot or the glyph alone; with no tile there is no box.
 */
export function BotTabMascot(props: {
  /** The live chat tile the tab shows; `null` where no tab wears a state. */
  readonly tile: EpicArtifactRef | null;
  /** What the box holds: a bot's 16px mascot, or a thread's 14px glyph. */
  readonly box: "mascot" | "thread";
  readonly children: ReactNode;
}): ReactNode {
  const store = use(BotTabStatesContext);
  if (props.tile === null) return props.children;
  return (
    <span
      data-testid={
        props.box === "mascot" ? "bot-tab-mascot" : "thread-tab-glyph"
      }
      className={cn(
        "relative inline-flex shrink-0",
        props.box === "mascot" ? "size-4" : "size-3.5",
      )}
    >
      {props.children}
      {store === null ? null : (
        <BotTabStateSlot store={store} tile={props.tile} />
      )}
    </span>
  );
}

function BotTabStateSlot(props: {
  readonly store: StoreApi<BotTabStates>;
  readonly tile: EpicArtifactRef;
}): ReactNode {
  const chatId = props.tile.id;
  const state = useStoreWithEqualityFn(
    props.store,
    (states): BotTabState | null => states.get(chatId) ?? null,
    sameBotTabState,
  );
  if (state === null) return null;
  return <BotTabStateCorner tile={props.tile} state={state} />;
}

/**
 * Whether the tab draws the viewer's own live, steerable chat of the bot or
 * thread whose row gave `state`, so its mark is never more than the tab
 * shows:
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
function useTabShowsOwnLiveBot(
  tile: EpicArtifactRef,
  state: BotTabState,
): boolean {
  const epicId = useOpenEpicId();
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
  const powers = useChatRowPowers(tile.id, state.hostId);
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
    if (session.readOnlyPool === true) return true;
    const { access } = session.store.getState();
    return access !== null && access.role !== "owner";
  });
  const takenInline = useSyncExternalStore(subscribeChatRemoteDeletion, () =>
    isChatRemoteDeleted(tile.instanceId),
  );
  const reachability = useHostReachability(tile.hostId);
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
 * Whether the chat a bot's or a thread's tab draws is the chat of the row
 * that gave its state, by owner. Where the tile's body is mounted, the owner
 * it is shown for decides: it must equal the row's owner, or, for a row that
 * names no owner, confirm the tile's own tag; while it is not yet
 * established the tab claims nothing. Where no body is mounted, a tagged
 * tile's tag must equal the row's owner, and an untagged tile, the viewer's
 * own chat by construction, shows only a row the viewer owns. Known gap: an
 * unmounted, untagged tab whose row is the viewer's personal chat, while the
 * tab would mount a team chat of the same host and id, shows the personal
 * row's state until it is mounted.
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

/** The mark, where the tab draws the person's own live chat of the row. */
function BotTabStateCorner(props: {
  readonly tile: EpicArtifactRef;
  readonly state: BotTabState;
}): ReactNode {
  const { state } = props;
  if (!useTabShowsOwnLiveBot(props.tile, state)) return null;
  return (
    <span
      data-testid="bot-tab-state-mark"
      data-mark={state.mark}
      // A disc of the tab's own ground, resting, hovered or in front, so the
      // mark reads as cut out of the mascot. The ground is the strip's
      // canvas under the tab's foreground tint.
      className="absolute -right-1 -bottom-1 flex size-3 items-center justify-center rounded-full bg-canvas"
    >
      <span
        aria-hidden
        className="absolute inset-0 rounded-full transition-[background-color] duration-300 ease-spring group-data-[active=true]:bg-foreground/8 group-data-[active=false]:group-hover:bg-foreground/5"
      />
      {state.mark === "working" ? (
        <WorkingGlyph />
      ) : (
        <StatusGlyph
          status={MARK_TONE[state.mark]}
          className="relative size-2.5"
          testId={undefined}
          label={MARK_LABEL[state.mark]}
        />
      )}
    </span>
  );
}

/** The running dots in a chat's tint, as a working chat's tab drew them. */
function WorkingGlyph(): ReactNode {
  const tone = useEpicNodeIconTone("chat");
  return (
    <span
      className={cn(
        "relative flex items-center justify-center",
        tone.className,
      )}
      style={tone.style}
    >
      <StatusGlyph
        status="running"
        // The dots keep their own 14px box; drawn at 10px as a whole.
        className="size-3.5 scale-[calc(10/14)]"
        testId={undefined}
        label={MARK_LABEL.working}
      />
    </span>
  );
}
