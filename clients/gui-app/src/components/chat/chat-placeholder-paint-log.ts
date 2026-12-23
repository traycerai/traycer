import { createContext, use, useEffect, type RefObject } from "react";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { appLogger } from "@/lib/logger";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

interface PlaceholderPaintLogSource {
  readonly epicId: string;
  readonly chatId: string;
  readonly botView: boolean;
  /** Whether the reader is at the end, so scrolling did not bring the row. */
  readonly atEndRef: RefObject<boolean>;
  readonly transcriptRef: RefObject<TranscriptWindow | null>;
  readonly getScroller: () => HTMLElement | null;
}

/** Null on a surface that draws rows outside a live transcript. */
export const PlaceholderPaintLogContext =
  createContext<PlaceholderPaintLogSource | null>(null);

function isOnScreen(row: HTMLElement, scroller: HTMLElement | null): boolean {
  if (scroller === null) return false;
  const view = scroller.getBoundingClientRect();
  const box = row.getBoundingClientRect();
  return box.bottom > view.top && box.top < view.bottom;
}

/**
 * Records a placeholder painted in front of a reader at the end of the chat:
 * what it stood for, the index's state, and how long it stayed. Rows a reader
 * scrolled to are expected to load and are not recorded.
 */
export function usePlaceholderPaintLog(
  rowRef: RefObject<HTMLElement | null>,
  entry: RowSkeletonEntry | null,
  ordinal: number,
): void {
  const source = use(PlaceholderPaintLogContext);
  const rowId = entry?.rowId ?? null;
  const role = entry?.role ?? null;
  useEffect(() => {
    if (source === null) return;
    let clear: (() => void) | null = null;
    // The list places a new row after it mounts; by the next frame it stands
    // where the reader sees it.
    const frame = requestAnimationFrame(() => {
      const row = rowRef.current;
      const transcript = source.transcriptRef.current;
      if (row === null || transcript === null || !source.atEndRef.current) {
        return;
      }
      if (!isOnScreen(row, source.getScroller())) return;
      const fields = {
        epicId: source.epicId,
        chatId: source.chatId,
        botView: source.botView,
        ordinal,
        rowId,
        role,
        rowCount: transcript.rowCount,
        epoch: transcript.epoch,
        invalidated: transcript.invalidated,
        skeletonComplete: transcript.skeletonComplete,
      };
      const paintedAt = performance.now();
      appLogger.info("[transcript] placeholder on screen", fields);
      clear = () => {
        appLogger.info("[transcript] placeholder cleared", {
          ...fields,
          shownMs: Math.round(performance.now() - paintedAt),
        });
      };
    });
    return () => {
      cancelAnimationFrame(frame);
      clear?.();
    };
  }, [ordinal, role, rowId, rowRef, source]);
}
