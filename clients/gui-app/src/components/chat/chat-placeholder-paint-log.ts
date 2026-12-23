import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { appLogger } from "@/lib/logger";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

interface PlaceholderPaintLogSource {
  readonly epicId: string;
  readonly chatId: string;
  readonly botView: boolean;
  /** False while the chat is concealed, which leaves its rows laid out. */
  readonly visible: boolean;
  /** Whether the reader is at the end, so scrolling did not bring the row. */
  readonly atEndRef: RefObject<boolean>;
  readonly transcriptRef: RefObject<TranscriptWindow | null>;
  readonly getScroller: () => HTMLElement | null;
}

/** Null on a surface that draws rows outside a live transcript. */
export const PlaceholderPaintLogContext =
  createContext<PlaceholderPaintLogSource | null>(null);

/**
 * Whether placeholders keep their space but paint nothing. Set at the end of a
 * bot's chat, under a message already drawn: most rows there draw nothing once
 * loaded, so a painted one would only flash. A reader who scrolls up to rows
 * still loading sees them painted.
 */
export const BlankPlaceholdersContext = createContext(false);

/**
 * Records a placeholder in front of a reader at the end of the chat: what it
 * stood for, whether it was painted, the index's state, and how long it stayed.
 * Rows a reader scrolled to are expected to load and are not recorded.
 */
export function usePlaceholderPaintLog(
  rowRef: RefObject<HTMLElement | null>,
  entry: RowSkeletonEntry | null,
  ordinal: number,
  painted: boolean,
): void {
  const source = use(PlaceholderPaintLogContext);
  const rowId = entry?.rowId ?? null;
  const role = entry?.role ?? null;
  // Read when the row comes on screen. Observing again on a change would record
  // a row the reader had already scrolled to.
  const paintedRef = useRef(painted);
  useLayoutEffect(() => {
    paintedRef.current = painted;
  }, [painted]);
  useEffect(() => {
    const row = rowRef.current;
    if (source === null || !source.visible || row === null) return;
    let clear: (() => void) | null = null;
    const show = (): void => {
      const transcript = source.transcriptRef.current;
      if (transcript === null || !source.atEndRef.current) return;
      const fields = {
        epicId: source.epicId,
        chatId: source.chatId,
        botView: source.botView,
        ordinal,
        rowId,
        role,
        painted: paintedRef.current,
        rowCount: transcript.rowCount,
        epoch: transcript.epoch,
        invalidated: transcript.invalidated,
        skeletonComplete: transcript.skeletonComplete,
      };
      const shownAt = performance.now();
      appLogger.info("[transcript] placeholder on screen", fields);
      clear = () => {
        clear = null;
        appLogger.info("[transcript] placeholder cleared", {
          ...fields,
          shownMs: Math.round(performance.now() - shownAt),
        });
      };
    };
    const observer = new IntersectionObserver(
      (entries) => {
        const onScreen = entries.at(-1)?.isIntersecting === true;
        if (!onScreen) clear?.();
        else if (clear === null) show();
      },
      { root: source.getScroller() },
    );
    observer.observe(row);
    return () => {
      observer.disconnect();
      clear?.();
    };
  }, [ordinal, role, rowId, rowRef, source]);
}
