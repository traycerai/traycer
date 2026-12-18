import { create } from "zustand";

/**
 * Per open chat tile, by tile instance id: whether the transcript the tile
 * first loaded holds a reply its bot sent to the person. A `pending` or
 * `unavailable` history picks the conversation view only with one
 * (`useChatHistoryWithholdsViews`).
 *
 * Made once per tile and then kept, so a reconnect, a later reply or an older
 * page never changes the view under the reader. It lives here rather than in
 * the tile's own state because a tile's component unmounts while the tile
 * stays open: only a few task surfaces stay mounted, and parking ends the
 * session. A second tile of the same chat decides for itself. The canvas close
 * sweep drops a closed tile's entry (`evictChatTileHistoryViews`).
 */
interface ChatTileHistoryViewState {
  readonly personReplyByTileInstanceId: Readonly<Record<string, boolean>>;
}

export const useChatTileHistoryViewStore = create<ChatTileHistoryViewState>(
  () => ({ personReplyByTileInstanceId: {} }),
);

/** The tile's decision, or `null` while it has none. */
export function selectChatTilePersonReply(
  tileInstanceId: string,
): (state: ChatTileHistoryViewState) => boolean | null {
  return (state) =>
    Object.hasOwn(state.personReplyByTileInstanceId, tileInstanceId)
      ? state.personReplyByTileInstanceId[tileInstanceId]
      : null;
}

/** Records the tile's decision unless it already has one. */
export function recordChatTilePersonReply(
  tileInstanceId: string,
  personReply: boolean,
): void {
  useChatTileHistoryViewStore.setState((state) =>
    Object.hasOwn(state.personReplyByTileInstanceId, tileInstanceId)
      ? state
      : {
          personReplyByTileInstanceId: {
            ...state.personReplyByTileInstanceId,
            [tileInstanceId]: personReply,
          },
        },
  );
}

/** Drops the decisions of tiles that closed. */
export function evictChatTileHistoryViews(
  tileInstanceIds: ReadonlyArray<string>,
): void {
  useChatTileHistoryViewStore.setState((state) => {
    const kept = Object.fromEntries(
      Object.entries(state.personReplyByTileInstanceId).filter(
        ([tileInstanceId]) => !tileInstanceIds.includes(tileInstanceId),
      ),
    );
    return Object.keys(kept).length ===
      Object.keys(state.personReplyByTileInstanceId).length
      ? state
      : { personReplyByTileInstanceId: kept };
  });
}
