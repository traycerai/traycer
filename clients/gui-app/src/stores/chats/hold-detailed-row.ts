import type { ChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import { skeletonOrdinalByRowId } from "@/stores/chats/transcript-window";

/**
 * Loads `rowId` in the window of a chat's Detailed view, opening that window
 * if it is not open yet, and keeps the row until the returned release. The row
 * is asked for as soon as that window's index lists it. A window holds a row
 * by its number, which another index can give to another row, so the hold moves
 * with the row and ends while no index lists it.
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
    letGo();
    if (ordinal === null) return;
    const release = store.getState().holdTranscriptOrdinal(ordinal);
    held = { ordinal, release };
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
