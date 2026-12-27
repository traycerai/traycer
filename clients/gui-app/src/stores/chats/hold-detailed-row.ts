import { withoutDrawnRows } from "@/stores/chats/background-transcript";
import type { ChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import { jumpLandingPlace } from "@/components/chat/chat-messages-scroll-helpers";
import { openingScreenOrdinals } from "@/stores/chats/opening-screen";
import { skeletonOrdinalByRowId } from "@/stores/chats/transcript-window";

/**
 * Loads the screen a jump to `rowId` opens the Detailed view of a chat on,
 * opening that view's window if it is not open yet, and keeps those rows until
 * the returned release. They are asked for as soon as that window's index lists
 * the row. A window holds a row by its number, which another index can give to
 * another row, so the hold moves with the row and ends while no index lists it.
 */
export function holdDetailedRow(
  views: ChatTranscriptViews,
  rowId: string,
): () => void {
  const releaseView = views.openHeld("detailed");
  let store = views.storeOf("detailed");
  let held: { readonly ordinal: number; readonly release: () => void } | null =
    null;
  let released = false;
  const listedAt = (): number | null =>
    skeletonOrdinalByRowId(store.getState().transcriptWindow.skeleton).get(
      rowId,
    ) ?? null;
  const letGo = (): void => {
    const previous = held;
    held = null;
    previous?.release();
  };
  const follow = (): void => {
    const ordinal = listedAt();
    if (released || ordinal === (held?.ordinal ?? null)) return;
    if (ordinal === null) return letGo();
    const previous = held;
    const state = store.getState();
    const { transcriptWindow } = state;
    const screen = openingScreenOrdinals({
      window: transcriptWindow,
      index: "detailed",
      opening: {
        savedPlace: jumpLandingPlace(rowId, rowId),
        oldHistory: null,
      },
      screenHeightPx: window.innerHeight,
      exchangePeers: transcriptWindow.exchangePeers,
    });
    // Every change to a running turn would bring all of it along again for a
    // row of it that is held.
    const around = withoutDrawnRows(transcriptWindow, screen ?? []);
    const release = state.holdTranscriptOrdinals([
      ...new Set([...around, ordinal]),
    ]);
    held = { ordinal, release };
    previous?.release();
  };
  // Moved after the write that listed the row, which has to finish first.
  const followSoon = (): void => {
    if (listedAt() !== (held?.ordinal ?? null)) queueMicrotask(follow);
  };
  let stopStore = store.subscribe(followSoon);
  const stopViews = views.subscribe(() => {
    const next = views.storeOf("detailed");
    if (next === store) return;
    stopStore();
    store = next;
    stopStore = store.subscribe(followSoon);
    queueMicrotask(() => {
      if (released || store !== next) return;
      letGo();
      follow();
    });
  });
  follow();
  return () => {
    released = true;
    stopViews();
    stopStore();
    letGo();
    releaseView();
  };
}
