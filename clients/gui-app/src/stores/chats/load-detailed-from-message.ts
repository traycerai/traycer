import type { ChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import {
  holdsEveryRecordFrom,
  skeletonOrdinalByRowId,
  TRANSCRIPT_WINDOW_MAX_BYTES,
  type OrdinalRange,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

/** How long the rows are waited for before they count as not to be had. */
export const DETAILED_ROWS_WAIT_MS = 5_000;

/** Whether the rows weigh no more than a window may hold at once. */
function fitsInWindow(window: TranscriptWindow, rows: OrdinalRange): boolean {
  let bytes = 0;
  for (let at = rows.fromOrdinal; at < rows.toOrdinal; at += 1) {
    bytes += window.skeleton[at]?.byteLength ?? 0;
  }
  return bytes <= TRANSCRIPT_WINDOW_MAX_BYTES;
}

/**
 * Loads a chat's Detailed rows from `messageId` down while the Focused view is
 * the one on screen, for what an edit of that message has to know of the rows
 * it clears. `onUnanswerable` runs once if they cannot all be held.
 *
 * Detailed draws nothing meanwhile, so its viewport is free to name the rows:
 * a viewport is read in whole frames and kept from eviction. The stop puts
 * back the one it found.
 */
export function loadDetailedFromMessage(
  views: ChatTranscriptViews,
  messageId: string,
  onUnanswerable: () => void,
): () => void {
  const releaseView = views.openHeld("detailed");
  let store = views.storeOf("detailed");
  /** The rows asked of `store`, and the viewport they took the place of. */
  let asked: {
    readonly rows: OrdinalRange;
    readonly epoch: number;
    readonly found: OrdinalRange | null;
  } | null = null;
  let read: TranscriptWindow | null = null;
  let gaveUp = false;
  let timer: number | null = null;

  const stopWaiting = (): void => {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
  };
  const giveUp = (): void => {
    stopWaiting();
    if (gaveUp) return;
    gaveUp = true;
    onUnanswerable();
  };
  const putBackViewport = (): void => {
    if (asked === null) return;
    const { epoch, found } = asked;
    asked = null;
    const detailed = store.getState();
    detailed.reportVisibleTranscriptRange(
      detailed.transcriptWindow.epoch === epoch ? found : null,
    );
  };

  const load = (): void => {
    const detailed = store.getState();
    const { transcriptWindow } = detailed;
    if (transcriptWindow === read) return;
    read = transcriptWindow;
    const held = holdsEveryRecordFrom(transcriptWindow, messageId);
    if (held) stopWaiting();
    else if (!gaveUp)
      timer ??= window.setTimeout(giveUp, DETAILED_ROWS_WAIT_MS);

    // An index still arriving, or one the host has moved past, names the wrong
    // rows.
    if (!transcriptWindow.skeletonComplete || transcriptWindow.invalidated) {
      return;
    }
    const fromOrdinal = skeletonOrdinalByRowId(transcriptWindow.skeleton).get(
      messageId,
    );
    if (fromOrdinal === undefined) {
      if (!held) giveUp();
      return;
    }
    const rows = { fromOrdinal, toOrdinal: transcriptWindow.rowCount };
    // A window keeps its viewport when its rows are renumbered, so one without
    // any is a new window that was asked for nothing.
    if (transcriptWindow.visibleOrdinals === null) asked = null;
    if (
      asked?.rows.fromOrdinal === rows.fromOrdinal &&
      asked.rows.toOrdinal === rows.toOrdinal
    ) {
      return;
    }
    if (!fitsInWindow(transcriptWindow, rows)) {
      if (!held) giveUp();
      return;
    }
    const before = asked ?? {
      epoch: transcriptWindow.epoch,
      found: transcriptWindow.visibleOrdinals,
    };
    asked = { ...before, rows };
    detailed.reportVisibleTranscriptRange(rows);
  };

  let stopStore = store.subscribe(load);
  const stopViews = views.subscribe(() => {
    const next = views.storeOf("detailed");
    if (next !== store) {
      stopStore();
      putBackViewport();
      store = next;
      stopStore = store.subscribe(load);
    }
    load();
  });
  load();

  return () => {
    stopWaiting();
    stopViews();
    stopStore();
    putBackViewport();
    releaseView();
  };
}
