import {
  hasOutsideStamp,
  outsideArrival,
} from "@traycer/protocol/persistence/chat-transcript/outside-activity";
import { focusedRowClasses } from "@traycer/protocol/persistence/chat-transcript/focused-classes";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { ChatTabPersistenceIdentity } from "./chat-tab-persistence-key";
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
  savedAnchorIsInRow,
  savedPlaceNamesRow,
  savedPlaceStandIns,
  type SavedChatTabScrollState,
} from "@/stores/chats/chat-tab-state-cache";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { MAX_FOLDED_SCREEN_READS } from "./recovery-ledger";
import { outsideActivityView } from "@/stores/chats/outside-activity-view";
import {
  hasNoOutsideFacts,
  isOrdinalSeated,
  openingEntry,
  spanMessages,
  spanEvents,
  type HydratedSpan,
  EAGER_TAIL_ROW_COUNT,
  focusedIndexLeavesOut,
  indexedActivity,
  skeletonOrdinalByRowId,
  type ExchangePeerIds,
  type TranscriptIndex,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

/** What a view of a chat opens on. */
export interface ViewOpening {
  readonly identity?: ChatTabPersistenceIdentity;
  /** Where the view opens; `null` opens it at the newest row. */
  readonly savedPlace: SavedChatTabScrollState | null;
  /** The old conversation this view folds. Its fold is closed at the open. */
  readonly oldHistory: ChatOldHistory | null;
}

interface OpeningScreenInput {
  readonly window: TranscriptWindow;
  readonly filterFullIndex?: boolean;
  /** The view that opens. */
  readonly index: TranscriptIndex;
  readonly opening: ViewOpening;
  readonly screenHeightPx: number;
  readonly exchangePeers: ExchangePeerIds;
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

// A snapshot may serve the end before its index reaches us. Count only
// the work rows the normal Focused classifier can positively omit. Keep
// this local to opening geometry: it grants no authority over a read.
function omittedBeforeIndex(
  window: TranscriptWindow,
  span: HydratedSpan,
): ReadonlySet<number> {
  const messages = spanMessages(window, span);
  const events = spanEvents(window, span);
  const rows = projectTranscriptRows({
    messages,
    events,
    chatId: "",
    activeTurnId: null,
  });
  const { classes, exchangeAgentIds } = focusedRowClasses(
    rows,
    messages,
    events,
    null,
  );
  const omitted = new Set<string>();
  rows.forEach(({ rowId }, at) => {
    if (
      classes[at] === "none" ||
      (classes[at] === "exchange" &&
        !exchangeAgentIds[at]?.some((id) => window.exchangePeers.has(id)))
    )
      omitted.add(rowId);
  });
  // Older hosts send a positional tail before the index names the rows.
  // Use projection order only when it accounts for that exact extent.
  const offsets = new Set<number>();
  span.rowIds.forEach((id, at) => {
    const projected = rows.length === span.rowIds.length ? rows[at].rowId : "";
    if (omitted.has(id || projected)) offsets.add(at);
  });
  return offsets;
}

// Skeleton chunks replace the index without replacing the served records.
// Cache only against those exact records and exchange peers. Neither a
// fresh ledger nor a changed set of peers can inherit an omission.
const beforeIndex = new WeakMap<
  TranscriptWindow["records"],
  WeakMap<
    HydratedSpan,
    { peers: ExchangePeerIds; omitted: ReadonlySet<number> }
  >
>();

function pendingClassifications({
  window,
  index,
  opening,
  filterFullIndex,
}: OpeningScreenInput) {
  if (
    index !== "focused" ||
    (window.focused ? window.skeletonComplete : !filterFullIndex) ||
    opening.oldHistory?.state === "unfolded"
  )
    return null;
  let classified = beforeIndex.get(window.records);
  if (!classified) {
    classified = new WeakMap();
    beforeIndex.set(window.records, classified);
  }
  return (at: number) => {
    const span = window.spans.find(
      (s) => s.fromOrdinal <= at && at < s.fromOrdinal + s.rowIds.length,
    );
    if (!span) return false;
    let entry = classified.get(span);
    if (entry?.peers !== window.exchangePeers) {
      entry = {
        peers: window.exchangePeers,
        omitted: omittedBeforeIndex(window, span),
      };
      classified.set(span, entry);
    }
    return entry.omitted.has(at - span.fromOrdinal);
  };
}

// A served tail may arrive before its index. Its messages prove that
// counting raw rows could hide a gap, but cannot say which bodies to read.
function servedActivity(window: TranscriptWindow, at: number): boolean {
  const span = window.spans.find(
    (s) => s.fromOrdinal <= at && at < s.fromOrdinal + s.rowIds.length,
  );
  if (!span) return false;
  return span.messageIds.some((id) => {
    const record = window.records.messages.get(id)?.record;
    if (record?.role === "assistant")
      return record.blocks.some(hasOutsideStamp);
    return (
      record?.role === "user" &&
      record.providerHistory !== "excluded" &&
      record.message.kind === "external" &&
      outsideArrival(record.message, id, "unknown") !== null
    );
  });
}

// Only the priming suffix of this snapshot proves classes ahead of the
// stream. Other carried rows can be displayed but cannot authorize a read.
function openingTail(window: TranscriptWindow, atEnd: boolean) {
  const served =
    atEnd &&
    window.outsideView !== undefined &&
    isOrdinalSeated(window, window.rowCount - 1);
  const partial = served && !window.skeletonComplete;
  let unknown = false;
  return {
    served,
    folded: false,
    entry(ordinal: number) {
      if (!partial) return window.skeleton[ordinal] ?? null;
      const entry = openingEntry(window, ordinal);
      if (!entry) unknown = true;
      return entry ?? null;
    },
    plan(ordinals: number[], moreAbove: boolean, filled: boolean) {
      const unresolved =
        (partial && this.folded && moreAbove && !filled) ||
        (unknown &&
          (moreAbove || ordinals.some((at) => !isOrdinalSeated(window, at))) &&
          (this.folded || servedActivity(window, window.rowCount - 1)));
      return {
        ordinals: ordinals.sort((left, right) => left - right),
        folded: served && this.folded,
        unresolved,
      };
    },
  };
}

/**
 * The rows that fill the screen a view opens on, oldest first: around the row
 * the saved place opens at, and upwards from the end of the chat where that is
 * nearer. A row the Focused view draws nothing for until it loads shows no
 * placeholder either, so it neither counts nor is named, and neither is a row
 * behind the closed fold. `null` while an index still arriving may name the
 * saved place.
 */
export function openingScreenOrdinals(
  input: OpeningScreenInput,
): readonly number[] | null {
  const plan = openingScreenPlan(input);
  return plan && !plan.unresolved ? plan.ordinals : null;
}

export function openingScreenPlan(input: OpeningScreenInput) {
  const { window, index, opening, screenHeightPx, exchangePeers } = input;
  const row = openingRow(input);
  if (row === null) return null;
  const head = foldEnd(window, opening.oldHistory);
  const drawsNothing = (ordinal: number, entry: RowSkeletonEntry): boolean =>
    focusedIndexLeavesOut(entry, exchangePeers) ||
    (courierHidesUnloadedRow(entry) && ordinal !== row.needed);
  const omitted = pendingClassifications(input);
  const outsideView = outsideActivityView(
    window.outsideView === "worker",
    index === "focused",
  );
  const tail = openingTail(
    window,
    outsideView !== undefined && row.ordinal === window.rowCount,
  );
  const hidden = (at: number, entry: RowSkeletonEntry | null) => {
    // A full index can stand in for Focused on open or switch. Its loaded
    // work rows have bodies but disappear when the view changes.
    if (entry === null || !window.focused)
      return at !== row.needed && omitted?.(at);
    return drawsNothing(at, entry);
  };
  const bounds = { row, head, rowCount: window.rowCount, screenHeightPx };
  // The byte estimate and the ordinary 20-row limit can both stop just
  // short of a visible line. Probe only proven entries, without recording
  // an index gap or requesting any bodies on behalf of the probe.
  let foldedRowPx: number | undefined;
  if (
    outsideView !== undefined &&
    window.outsideView !== undefined &&
    (tail.served || row.ordinal < window.rowCount) &&
    (window.openingSuffixFrom !== undefined ||
      !hasNoOutsideFacts(window.skeleton))
  ) {
    const least = shortestRowHeight(index);
    let left = MAX_FOLDED_SCREEN_READS;
    walkScreen(
      bounds,
      (at) => {
        const entry = openingEntry(window, at);
        // A saved line still counts even when we need its anchor body.
        if (!entry || indexedActivity(entry)) {
          if (entry)
            foldedRowPx = Math.min(
              least,
              index === "focused" ? PLACEHOLDER_MIN_HEIGHT_PX : DETAILED_ROW_PX,
            );
          left = 0;
          return 0;
        }
        if (hidden(at, entry)) return 0;
        left--;
        return least;
      },
      () => left > 0,
    );
  }
  const ordinals: number[] = [];
  const { moreAbove, filled } = walkScreen(
    bounds,
    (at) => {
      const entry = tail.entry(at);
      if (
        outsideView !== undefined &&
        at !== row.needed &&
        indexedActivity(entry)
      ) {
        tail.folded = true;
        return 0;
      }
      if (hidden(at, entry)) return 0;
      ordinals.push(at);
      return foldedRowPx ?? rowHeight(window, index, entry);
    },
    () =>
      ordinals.length <
      (foldedRowPx !== undefined || tail.folded
        ? MAX_FOLDED_SCREEN_READS
        : EAGER_TAIL_ROW_COUNT),
  );
  return tail.plan(ordinals, moreAbove, filled);
}

function walkScreen(
  {
    row,
    head,
    rowCount,
    screenHeightPx,
  }: {
    row: OpeningRow;
    head: number;
    rowCount: number;
    screenHeightPx: number;
  },
  measure: (at: number) => number,
  more: () => boolean,
) {
  const opensAt = Math.max(row.ordinal, head);
  let height = 0;
  const hasRoom = () => height < screenHeightPx && more();
  if (opensAt < rowCount && hasRoom()) height += measure(opensAt);
  if (row.isReadInto) height = 0;
  const withSpaceAbove = height + row.abovePx;
  let above = opensAt - 1;
  for (; above >= head && hasRoom() && height < withSpaceAbove; above -= 1)
    height += measure(above);
  // The top one of those can be partly out of view.
  height = Math.min(height, withSpaceAbove);
  for (let at = opensAt + 1; at < rowCount && hasRoom(); at += 1)
    height += measure(at);
  for (; above >= head && hasRoom(); above -= 1) height += measure(above);
  return { moreAbove: above >= head, filled: height >= screenHeightPx };
}

// A folded line can expose short rows beyond the served bodies. The shortest
// Focused bubble has 1.5rem of text, 1.5rem of padding, a 0.5rem gap and two
// 1px borders. In Detailed the shortest row is a one-line assistant reply.
function shortestRowHeight(index: TranscriptIndex): number {
  const { uiFontSize } = useSettingsStore.getState();
  return index === "focused" ? 3.5 * uiFontSize + 2 : 5.75 * uiFontSize;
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

interface OpeningRow {
  /** The row the view opens at, or one past the newest one. */
  readonly ordinal: number;
  /** How much of the screen the rows above that one fill, at most. */
  readonly abovePx: number;
  /** A row to load though it shows no placeholder: the view opens at it. */
  readonly needed: number | null;
  /** Whether the row is read further down, so that little of it can be below. */
  readonly isReadInto: boolean;
}

/**
 * Where the view opens. A place read off this view names the rows it showed, and
 * the screen starts at the first. Any other says only which row to open at and
 * how far down the screen: which rows this view has above it is not known.
 */
function openingRow(input: OpeningScreenInput): OpeningRow | null {
  const { window, index, exchangePeers } = input;
  const { savedPlace } = input.opening;
  const { skeleton, skeletonComplete } = window;
  const at = (ordinal: number): OpeningRow => ({
    ordinal,
    abovePx: 0,
    needed: null,
    isReadInto: false,
  });
  const atTheEnd = at(window.rowCount);
  if (savedPlace?.mode !== "free-scrolling") return atTheEnd;
  if (savedPlace.standIns === undefined) {
    const named = skeleton.findIndex(
      (entry) =>
        entry !== undefined && savedPlaceNamesRow(savedPlace, entry.rowId),
    );
    if (named === -1) return skeletonComplete ? atTheEnd : null;
    // The screen can start at another row the place names, above the one it is
    // anchored in.
    const anchor = skeleton.findIndex(
      (entry) =>
        entry !== undefined && savedAnchorIsInRow(savedPlace, entry.rowId),
    );
    return { ...at(named), needed: anchor === -1 ? named : anchor };
  }
  const isDrawn = (entry: RowSkeletonEntry | undefined): boolean =>
    entry !== undefined &&
    (window.focused === null || !focusedIndexLeavesOut(entry, exchangePeers));
  // Focused can join a row's line into the row above it.
  const joinsPx = index === "focused" ? 1 : 0;
  const own = skeleton.findIndex(
    (entry) =>
      entry !== undefined &&
      savedAnchorIsInRow(savedPlace, entry.rowId) &&
      isDrawn(entry),
  );
  if (own !== -1) {
    const { offset, readerAnchorReading: reading } = savedPlace;
    return {
      ordinal: own,
      // This view can draw less of the row above the paragraph being read,
      // which keeps its height on the screen.
      abovePx: Math.max(offset + (reading?.offsetInRow ?? 0), joinsPx),
      needed: own,
      isReadInto: reading !== undefined,
    };
  }
  if (!skeletonComplete) return null;
  const ordinalOf = skeletonOrdinalByRowId(skeleton);
  for (const { key, offset } of savedPlaceStandIns(savedPlace)) {
    const ordinal = ordinalOf.get(key);
    if (ordinal === undefined || !isDrawn(skeleton[ordinal])) continue;
    const abovePx = Math.max(offset, joinsPx);
    return { ordinal, abovePx, needed: ordinal, isReadInto: false };
  }
  return atTheEnd;
}

/** One past the last row the closed fold of an old conversation holds. */
export function foldEnd(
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
