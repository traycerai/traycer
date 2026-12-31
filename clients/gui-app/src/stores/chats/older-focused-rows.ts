import {
  historyPageStart,
  rowsTakingPlace,
  settleWindowBytes,
  transcriptHydrationGaps,
  type OrdinalRange,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import { TRANSCRIPT_RANGE_MAX_BYTES } from "@traycer/protocol/persistence/chat-transcript/read-range";

/** How many rows of the list in `range` are not loaded. */
export function missingFocusedRows(
  window: TranscriptWindow,
  range: OrdinalRange,
): number {
  return transcriptHydrationGaps(window, range).reduce(
    (rows, gap) => rows + rowsTakingPlace(window, gap),
    0,
  );
}

/**
 * The next page of older rows to read ahead of the person: the lowest missing
 * ones above `toOrdinal`, less than one answer holds. `null` once none is
 * missing, or the next one would take the loaded rows past `limitBytes`.
 */
export function olderFocusedPage(
  window: TranscriptWindow,
  toOrdinal: number,
  limitBytes: number,
): OrdinalRange | null {
  const gap = transcriptHydrationGaps(window, {
    fromOrdinal: 0,
    toOrdinal,
  }).at(-1);
  if (gap === undefined) return null;
  const room = limitBytes - settleWindowBytes(window).hydratedBytes;
  const nextRowBytes = window.skeleton[gap.toOrdinal - 1]?.byteLength ?? 0;
  if (room <= 0 || nextRowBytes > room) return null;
  const start = historyPageStart(
    window,
    gap.toOrdinal,
    window.rowCount,
    Math.min(room, TRANSCRIPT_RANGE_MAX_BYTES),
  );
  return {
    fromOrdinal: Math.max(gap.fromOrdinal, start),
    toOrdinal: gap.toOrdinal,
  };
}
