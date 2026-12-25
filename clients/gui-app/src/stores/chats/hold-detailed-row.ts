import type { ChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import { skeletonOrdinalByRowId } from "@/stores/chats/transcript-window";

/**
 * Loads `rowId` in the window of a chat's Detailed view, opening that window
 * if it is not open yet, and keeps the row until the returned release. The row
 * is asked for as soon as that window's index lists it.
 */
export function holdDetailedRow(
  views: ChatTranscriptViews,
  rowId: string,
): () => void {
  views.open("detailed");
  const store = views.storeOf("detailed");
  let releaseRow: (() => void) | null = null;
  let released = false;
  const listedAt = (): number | undefined =>
    skeletonOrdinalByRowId(store.getState().transcriptWindow.skeleton).get(
      rowId,
    );
  const hold = (): void => {
    const ordinal = listedAt();
    if (released || releaseRow !== null || ordinal === undefined) return;
    stop();
    releaseRow = store.getState().holdTranscriptOrdinal(ordinal);
  };
  // Asked for after the write that listed the row, which has to finish first.
  const stop = store.subscribe(() => {
    if (listedAt() !== undefined) queueMicrotask(hold);
  });
  hold();
  return () => {
    released = true;
    stop();
    releaseRow?.();
  };
}
