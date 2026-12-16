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
import { useAdmittedChatOpenMember } from "@/lib/chats/chat-open-expectations";
import { useOpenEpicId } from "@/lib/epic-selectors";
import {
  useExistingChatSessionHandle,
  useTileSessionAddress,
} from "@/lib/registries/chat-session-registry";
import {
  isChatRemoteDeleted,
  subscribeChatRemoteDeletion,
} from "@/components/epic-canvas/surface-host/remote-deleted-chat-registry";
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
 * A bot's mascot in a canvas tab, in a fixed 16px box whose lower-right
 * corner wears the bot's mark, so the tab keeps its width with or without
 * one. Outside a desktop canvas the box holds the mascot alone.
 */
export function BotTabMascot(props: {
  /** The live chat tile the tab shows. */
  readonly tile: EpicArtifactRef;
  readonly children: ReactNode;
}): ReactNode {
  const store = use(BotTabStatesContext);
  return (
    <span
      data-testid="bot-tab-mascot"
      className="relative inline-flex size-4 shrink-0"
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
 * Whether the tab draws the viewer's own live, steerable chat of the bot
 * whose row gave `state`, so its mark is never more than the tab shows:
 *
 * - the owner the tile is tagged or opened for, when it names one, is the
 *   bot's own (a live tab of another account's chat under the same id and
 *   host is another chat);
 * - the bot's row does not say it is read-only or set aside;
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
  const admitted = useAdmittedChatOpenMember(
    { epicId, chatId: tile.id, hostId: tile.hostId },
    tile.instanceId,
  );
  const owner = tile.ownerUserId ?? admitted?.expected.ownerUserId ?? null;
  const powers = useChatRowPowers(tile.id, state.hostId);
  // The session the tile last selected; a tile opened for an owner selects
  // its own, and none is read before it does.
  const selected = useTileSessionAddress(tile.instanceId);
  const session = useExistingChatSessionHandle(
    epicId,
    selected ?? tile.id,
    selected === null && owner !== null ? null : tile.hostId,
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
    (owner === null || owner === state.ownerUserId) &&
    powers === "full" &&
    !sessionReadOnly &&
    !takenInline &&
    reachability.status !== "unreachable"
  );
}

/** The mark, where the tab draws the bot's own live chat. */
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
