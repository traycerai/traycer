import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  PLACEHOLDER_MIN_HEIGHT_PX,
  placeholderRowHeight,
} from "@/components/chat/chat-transcript-placeholder-height";
import { courierHidesUnloadedRow } from "@/components/courier/courier-transcript-projection";
import {
  oldHistoryCut,
  oldHistoryOrdinalEnd,
} from "@/lib/chat/old-history-cut";
import {
  savedPlaceNamesRow,
  type SavedChatTabScrollState,
} from "@/stores/chats/chat-tab-state-cache";
import {
  EAGER_TAIL_ROW_COUNT,
  focusedIndexLeavesOut,
  type ExchangePeerIds,
  type TranscriptIndex,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

/** What a view of a chat opens on. */
export interface ViewOpening {
  /** Where the view opens; `null` opens it at the newest row. */
  readonly savedPlace: SavedChatTabScrollState | null;
  /** The old conversation this view folds. Its fold is closed at the open. */
  readonly oldHistory: ChatOldHistory | null;
}

/**
 * What a row of the Detailed view counts towards a screen. A row can draw much
 * shorter than its bytes suggest, a long turn with its steps closed above all,
 * and a row too few would show as a grey one. So each counts the same, also one
 * the index does not list yet: the rows named do not change as it arrives, and
 * their read is sent once.
 */
const DETAILED_ROW_PX = 80;

/** The most a row counts in a Focused view that is drawn from the full index. */
const FULL_INDEX_FOCUSED_ROW_MAX_PX = 160;

/**
 * The rows that fill the screen a view opens on, oldest first: from the first
 * one the saved place names, and upwards from the end of the chat where that is
 * nearer. A row the Focused view draws nothing for until it loads shows no
 * placeholder either, so it neither counts nor is named, and neither is a row
 * behind the closed fold. `null` while an index still arriving may name the
 * saved place.
 */
export function openingScreenOrdinals(input: {
  readonly window: TranscriptWindow;
  /** The view that opens. */
  readonly index: TranscriptIndex;
  readonly opening: ViewOpening;
  readonly screenHeightPx: number;
  readonly exchangePeers: ExchangePeerIds;
}): readonly number[] | null {
  const { window, index, opening, screenHeightPx, exchangePeers } = input;
  const named = openingOrdinal(window, opening.savedPlace);
  if (named === null) return null;
  const head = foldEnd(window, opening.oldHistory);
  const opensAt = Math.max(named, head);
  const ordinals: number[] = [];
  let height = 0;
  const hasRoom = (): boolean =>
    height < screenHeightPx && ordinals.length < EAGER_TAIL_ROW_COUNT;
  const place = (ordinal: number): void => {
    const entry = window.skeleton[ordinal] ?? null;
    if (
      window.focused !== null &&
      entry !== null &&
      (focusedIndexLeavesOut(entry, exchangePeers) ||
        courierHidesUnloadedRow(entry))
    )
      return;
    ordinals.push(ordinal);
    height += rowHeight(window, index, entry);
  };
  for (let at = opensAt; at < window.rowCount && hasRoom(); at += 1) place(at);
  for (let at = opensAt - 1; at >= head && hasRoom(); at -= 1) place(at);
  return ordinals.sort((left, right) => left - right);
}

/**
 * What a row counts towards the screen, in px. In a Focused index any row can
 * draw as one line, whatever work its turn holds.
 */
function rowHeight(
  window: TranscriptWindow,
  index: TranscriptIndex,
  entry: RowSkeletonEntry | null,
): number {
  if (index === "detailed") return DETAILED_ROW_PX;
  return Math.min(
    window.focused === null
      ? FULL_INDEX_FOCUSED_ROW_MAX_PX
      : PLACEHOLDER_MIN_HEIGHT_PX,
    placeholderRowHeight(entry),
  );
}

/** The first row in view at the open, or one past the newest row. */
function openingOrdinal(
  window: TranscriptWindow,
  savedPlace: SavedChatTabScrollState | null,
): number | null {
  if (savedPlace?.mode !== "free-scrolling") return window.rowCount;
  const named = window.skeleton.findIndex(
    (entry) =>
      entry !== undefined && savedPlaceNamesRow(savedPlace, entry.rowId),
  );
  if (named !== -1) return named;
  return window.skeletonComplete ? window.rowCount : null;
}

/** One past the last row the closed fold of an old conversation holds. */
function foldEnd(
  window: TranscriptWindow,
  oldHistory: ChatOldHistory | null,
): number {
  const cut = oldHistoryCut({ oldHistory, messages: [], window });
  if (cut?.kind !== "fold") return 0;
  return oldHistoryOrdinalEnd({
    cut,
    window,
    createdAtOf: (ordinal) => window.skeleton[ordinal]?.createdAt ?? null,
  });
}
