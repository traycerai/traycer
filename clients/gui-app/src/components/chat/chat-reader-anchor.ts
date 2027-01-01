import { publishedRowOwners } from "@/stores/chats/drawn-screen";
import {
  type ClosedLayout,
  type ReadingRow,
  closedReadingRows,
  sameReadingRows,
} from "./closed-reading-rows";
import type { LegendListRef, LegendListState } from "@legendapp/list/react";
import {
  assistantRowId,
  assistantRowTurnKey,
  assistantSliceRowId,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { messageIdForBlock } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { chatTimelineRowKeyForBlock } from "@/components/chat/chat-messages-scroll-helpers";
import { startsPart } from "@/stores/chats/assistant-turn-parts";
import {
  type SegmentBlockNode,
  localBlockTarget,
  segmentBlockChildren,
  segmentContainsBlockId,
} from "@/stores/chats/segment-block-ids";
import {
  matchingReaderAnchorNodes,
  readerAnchorNodeMatches,
  tailBlockHead,
  type ChatTimelineReaderAnchorCapture,
} from "@/components/chat/chat-timeline-follow-latch";
import {
  foldHoldsRowId,
  type ClosedOldHistoryFold,
} from "@/lib/chat/old-history-cut";
import { contentFingerprint } from "@/lib/text-hash";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import {
  savedChatTabAnchorRowKey,
  type ChatTabScrollMode,
  type SavedChatReaderAnchorReading,
  type SavedChatTabScrollState,
} from "@/stores/chats/chat-tab-state-cache";
import type { FoldedOutsideRows } from "@/components/courier/courier-outside-folds";
import {
  activityPartKey,
  activitySourceId,
  activityLineForRow,
} from "@/components/courier/outside-fold-open";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import { requestIdOfAnswerMessage } from "@/components/chat/segments/use-request-session";
import { isPersonReactionEntry } from "@/lib/chat/person-reaction-rows";
import {
  skeletonOrdinalByRowId,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";

/** How far the reading may stand from where the reader's anchor saw it. */
const SAVED_READING_HELD_PX = 1;
/** How far two widths of a row may differ and still lay it out alike. */
const SAVED_READING_SAME_WIDTH_PX = 1;

interface ReaderAnchorPlacement {
  readonly key: string;
  readonly captureKey: string;
  readonly offsetInRow: number;
  readonly screenOffset: number;
  readonly reading: ChatTimelineReaderAnchorCapture["reading"];
}

/**
 * The message of `rowId`'s turn that holds the block, also inside a card. A
 * steer can have split the turn into other rows since.
 */
function turnMessageWithBlock(
  messages: ReadonlyArray<ChatMessageModel>,
  rowId: string,
  blockId: string,
): string | null {
  const turnKey = assistantRowTurnKey(rowId);
  return messageIdForBlock(
    messages.filter(
      ({ id }) =>
        id === rowId ||
        (turnKey !== null && assistantRowTurnKey(id) === turnKey),
    ),
    blockId,
  );
}

/** Look up one paragraph in the old selection only at publication. */
export function publishedReadingRecord(
  window: TranscriptWindow,
  rowId: string,
  blockId: string,
  head: string,
): string | null {
  if (!window.turnLayout) return null;
  const owner = publishedRowOwners(window.turnLayout.rows).get(rowId);
  if (!owner) return null;
  const selection = window.turns?.published.get(owner);
  if (!selection) return null;
  const matches: string[] = [];
  const paragraphs: string[] = [];
  for (const { record } of selection.entries()) {
    if (!("role" in record) || record.role !== "assistant") continue;
    const block = record.blocks.find((block) => block.blockId === blockId);
    if (!block) continue;
    matches.push(record.messageId);
    if (block.type === "text" && head && block.text.includes(head))
      paragraphs.push(record.messageId);
  }
  if (matches.length === 1) return matches[0];
  return paragraphs.length === 1 ? paragraphs[0] : null;
}

function* readingBlocks(
  segments: readonly SegmentBlockNode[],
  blockId: string,
): Generator<SegmentBlockNode> {
  for (const segment of segments) {
    if (segment.id === blockId) yield segment;
    const nested = segmentBlockChildren(segment);
    if (nested.length) yield* readingBlocks(nested, blockId);
  }
}

function unmarkedReadingMatches(
  segment: SegmentBlockNode,
  message: ChatMessageModel,
  reading: NonNullable<ChatTimelineReaderAnchorCapture["reading"]>,
) {
  const { recordId, head } = reading;
  if (
    recordId &&
    message.persistentMessageId !== recordId &&
    !message.turnMessageIds?.includes(recordId)
  )
    return false;
  if ("markdown" in segment && typeof segment.markdown === "string")
    return head.length > 0 && segment.markdown.includes(head);
  return !!recordId;
}

function publishedBlockRow(
  messages: readonly ChatMessageModel[],
  blockId: string,
  reading: NonNullable<ChatTimelineReaderAnchorCapture["reading"]>,
) {
  const { recordId, localBlockId } = reading;
  if (localBlockId) {
    const rowId = messageIdForBlock(messages, localBlockId);
    if (rowId !== null) return { rowId, target: localBlockId };
  }
  const fallback: string[] = [];
  for (const message of messages) {
    for (const segment of readingBlocks(message.segments, blockId)) {
      // A steer can leave both slices naming every record in the turn.
      // Match the record and the block on the same segment.
      if (
        recordId &&
        "sourceMessageId" in segment &&
        segment.sourceMessageId !== undefined
      ) {
        if (segment.sourceMessageId === recordId)
          return { rowId: message.id, target: localBlockTarget(segment) };
        continue;
      }
      if (unmarkedReadingMatches(segment, message, reading))
        fallback.push(message.id);
    }
  }
  return fallback.length === 1 ? { rowId: fallback[0], target: blockId } : null;
}

// A first steer renames the start of the turn. Keep the fallback offset
// if that first row still holds the scoped block but the exact element
// disappears (for example, an image replaces its error).
function keepsTurnStart(
  messages: readonly ChatMessageModel[],
  reading: NonNullable<ChatTimelineReaderAnchorCapture["reading"]>,
  {
    mappedKey,
    target,
    splitLongTurns,
  }: {
    mappedKey: string;
    target: string | null;
    splitLongTurns: boolean;
  },
): boolean {
  const { rowId, segmentId } = reading.row;
  const { localBlockId } = reading;
  if (segmentId !== null || !localBlockId || mappedKey === rowId) return false;
  const turn = assistantRowTurnKey(rowId);
  if (
    turn === null ||
    rowId !== assistantRowId(turn) ||
    mappedKey !== assistantSliceRowId(turn, 0, true)
  )
    return false;
  if (target === localBlockId) return true;
  const first = messages.find(({ id }) => id === mappedKey);
  // Before the record is assigned, a bare id can also name a block
  // drawn in another list row of this same message.
  if (
    !first?.segments.some((part) => segmentContainsBlockId(part, localBlockId))
  )
    return false;
  return (
    chatTimelineRowKeyForBlock(
      [first],
      mappedKey,
      localBlockId,
      splitLongTurns,
    ) === mappedKey
  );
}

function readingCandidates(
  reading: ChatTimelineReaderAnchorCapture["reading"],
  messages: readonly ChatMessageModel[],
  splitLongTurns: boolean,
  switching: boolean,
) {
  if (reading === null) return null;
  const { rowId, segmentId } = reading.row;
  const savedKey = segmentId === null ? rowId : rowId + "#" + segmentId;
  const blockId = reading.blockId ?? segmentId;
  let owner: string | null = rowId;
  let target = blockId;
  if (blockId !== null) {
    if (reading.recordId === undefined)
      owner = turnMessageWithBlock(messages, rowId, blockId);
    else {
      const match = publishedBlockRow(messages, blockId, reading);
      owner = match?.rowId ?? null;
      target = match?.target ?? blockId;
    }
  }
  // Navigation can target the beginning of a turn. That fallback says
  // nothing about whether a paragraph survived a change of view.
  if (switching && owner === null) return { savedKey, choices: [] };
  const mappedKey = chatTimelineRowKeyForBlock(
    messages,
    owner ?? rowId,
    target,
    splitLongTurns,
  );
  if (switching) return { savedKey, choices: [mappedKey] };
  // A named part still describes the captured point when no painted block
  // supplied a better identity. A guessed segment can map to its unsplit owner.
  const choices =
    reading.blockId === null ? [savedKey, mappedKey] : [mappedKey, savedKey];
  const sameStart = keepsTurnStart(messages, reading, {
    mappedKey,
    target,
    splitLongTurns,
  });
  return { savedKey, choices, sameStart };
}

// During an automatic change keep the actual paragraph, even when clipped.
// When work disappears, a reply in its own turn wins, then the next row
// below the reading line. A deliberate switch uses placeInOtherView instead.
function adjacentReadingKey(
  view: NonNullable<ChatTimelineReaderAnchorCapture["view"]>,
  source: string,
  current: ReadonlyMap<string, number>,
): string | undefined {
  const at = view.index.get(source);
  if (at === undefined) return undefined;
  let above: string | undefined;
  for (const [key, index] of view.index) {
    if (!current.has(key)) continue;
    if (index > at) return key;
    above = key;
  }
  return above;
}

/** Only the closed fold that actually took the reading can own a miss. */
export function foldTookReading(
  capture: ChatTimelineReaderAnchorCapture | null,
  fold: ClosedOldHistoryFold | null,
): boolean {
  const at = capture?.reading?.row ?? capture?.rows.at(0);
  return !!at && fold !== null && foldHoldsRowId(fold, at.rowId);
}

export function placeChatReaderAnchor(
  capture: ChatTimelineReaderAnchorCapture,
  {
    rows,
    listIndex,
    activityTargets,
    folded = false,
    focused,
  }: {
    readonly folded?: boolean;
    readonly focused?: boolean;
    readonly activityTargets?: FoldedOutsideRows["targets"];
    readonly rows: readonly TranscriptListRow[];
    readonly listIndex: ReadonlyMap<string, number>;
  },
  messages: ReadonlyArray<ChatMessageModel>,
  splitLongTurns: boolean,
): ReadonlyArray<ReaderAnchorPlacement> {
  const switching =
    capture.view !== undefined &&
    focused !== undefined &&
    capture.view.focused !== focused;
  const activityChoices = (
    row: ChatTimelineReaderAnchorCapture["rows"][number],
  ): string[] => {
    const target = activityTargets?.get(row.activity?.key ?? row.rowId);
    if (!target) return [];
    return row.activity?.suffix
      ? [target.line + row.activity.suffix, target.line]
      : [target.line];
  };
  const candidates = capture.rows.map((row) => {
    const { rowId, segmentId, screenTop } = row;
    const savedKey = segmentId === null ? rowId : `${rowId}#${segmentId}`;
    const turnKey = assistantRowTurnKey(rowId);
    const firstSlice =
      turnKey === null ? rowId : assistantSliceRowId(turnKey, 0, true);
    return {
      savedKey,
      choices: switching
        ? [savedKey, ...activityChoices(row)]
        : [savedKey, rowId, firstSlice, ...activityChoices(row)],
      screenTop,
    };
  });
  const reading = capture.reading;
  const preferred = readingCandidates(
    reading,
    messages,
    splitLongTurns,
    switching,
  );

  // A preferred key outside the height-capped slice can still trigger a
  // re-seat. On a miss, check all the capture's alternatives in one pass,
  // retaining only the few absent keys instead of indexing the whole chat.
  let absent: Set<string> | undefined;
  const hasKey = (key: string): boolean => {
    if (listIndex.has(key)) return true;
    if (listIndex.size === rows.length) return false;
    if (absent === undefined) {
      absent = new Set(preferred?.choices);
      for (const candidate of candidates) {
        for (const choice of candidate.choices) absent.add(choice);
      }
      for (const row of rows) {
        absent.delete(row.key);
        if (absent.size === 0) break;
      }
    }
    return !absent.has(key);
  };

  const placements = new Map<string, ReaderAnchorPlacement>();
  if (reading !== null && preferred !== null) {
    preferred.choices.push(...activityChoices(reading.row));
    const key = preferred.choices.find(hasKey);
    if (key !== undefined) {
      placements.set(key, {
        key,
        captureKey: preferred.savedKey,
        offsetInRow:
          key === preferred.savedKey ||
          preferred.sameStart === true ||
          reading.row.activity !== undefined
            ? reading.offsetInRow
            : 0,
        screenOffset: reading.screenOffset,
        reading,
      });
    }
  }
  for (const { savedKey, choices, screenTop } of candidates) {
    // The same row key can now name a different first block.
    if (switching && preferred?.savedKey === savedKey) continue;
    const key = choices.find(hasKey);
    if (key !== undefined && !placements.has(key)) {
      placements.set(key, {
        key,
        captureKey: savedKey,
        offsetInRow: 0,
        screenOffset: screenTop,
        reading: null,
      });
    }
  }
  return placementsForView(
    capture,
    { focused, listIndex, rows, folded },
    Array.from(placements.values()),
  );
}

// Compare the old positions, not the ordinals after work was folded.
// On a tie, prefer the continuation below the reading line.
function nearestReply(
  rows: readonly TranscriptListRow[],
  before: ReadonlyMap<string, number>,
  saved: string,
  turn: string,
): string | undefined {
  const at = before.get(saved);
  let best: string | undefined;
  let distance = Infinity;
  for (const row of rows) {
    if (row.kind !== "hydrated" || assistantRowTurnKey(row.model.id) !== turn)
      continue;
    best ??= row.key;
    // Part zero loses its suffix. Its first surviving segment can have
    // occupied a much later part in the original turn.
    const first =
      row.key === row.model.id ? row.model.segments.at(0) : undefined;
    const position =
      (first && before.get(row.model.id + "#" + first.id)) ??
      before.get(row.key) ??
      before.get(row.model.id);
    if (position === undefined || at === undefined) continue;
    const gap = Math.abs(position - at);
    if (gap < distance || (gap === distance && position > at)) {
      best = row.key;
      distance = gap;
    }
  }
  return best;
}

function placementsForView(
  capture: ChatTimelineReaderAnchorCapture,
  view: {
    folded: boolean;
    focused: boolean | undefined;
    rows: readonly TranscriptListRow[];
    listIndex: ReadonlyMap<string, number>;
  },
  placements: readonly ReaderAnchorPlacement[],
): readonly ReaderAnchorPlacement[] {
  const origin = capture.view;
  if (!origin || view.focused === undefined || origin.focused === view.focused)
    return placements;
  const at = capture.reading?.row ?? capture.rows.at(0);
  if (!at) return placements;
  const saved =
    at.segmentId === null ? at.rowId : at.rowId + "#" + at.segmentId;
  const same = placements.find((candidate) => candidate.captureKey === saved);
  if (same) return [same, ...placements.filter((other) => other !== same)];
  // A closed fold owns the missing rows. Keep a surviving visible row,
  // or let the fold arrival place the reader before inventing a neighbour.
  if (view.folded) return placements;
  // The visible reply can be a different slice of this turn even when
  // none of the blocks from the work under the reader survived.
  const turn = assistantRowTurnKey(at.rowId);
  const reply =
    turn === null
      ? undefined
      : nearestReply(view.rows, origin.index, saved, turn);
  const key = reply ?? adjacentReadingKey(origin, saved, view.listIndex);
  if (key === undefined) return placements;
  return [
    { key, captureKey: saved, offsetInRow: 0, screenOffset: 0, reading: null },
  ];
}

export function sameReaderAnchorPlacements(
  left: ReadonlyArray<ReaderAnchorPlacement>,
  right: ReadonlyArray<ReaderAnchorPlacement>,
): boolean {
  return (
    left.length === right.length &&
    left.every((a, index) => {
      const b = right[index];
      return (
        a.key === b.key &&
        a.captureKey === b.captureKey &&
        a.screenOffset === b.screenOffset &&
        a.offsetInRow === b.offsetInRow &&
        a.reading === b.reading
      );
    })
  );
}

interface RenderedRows {
  readonly getState: () => Pick<
    LegendListState,
    "indexByKey" | "elementAtIndex"
  >;
}

function renderedRow(list: RenderedRows | null, key: string): Element | null {
  const state = list?.getState();
  const index = state?.indexByKey(key);
  const row: unknown =
    index === undefined ? null : state?.elementAtIndex(index);
  return row instanceof Element ? row : null;
}

export function resolveReaderAnchorNode(
  list: RenderedRows | null,
  key: string,
  reading: NonNullable<ReaderAnchorPlacement["reading"]>,
): Element | null {
  const row = renderedRow(list, key);
  if (row === null) return null;
  const { element, blockId, head } = reading;
  const matches = (node: Element): boolean =>
    readerAnchorNodeMatches(node, head);
  if (element && row.contains(element) && matches(element)) return element;
  if (blockId === null) return null;
  const block = reading.localBlockId
    ? row.querySelector(
        `[data-local-block-id="${CSS.escape(reading.localBlockId)}"]`,
      )
    : row.querySelector(`[data-block-id="${CSS.escape(blockId)}"]`);
  if (block === null) return null;
  if (element === null || reading.occurrence === undefined) return null;
  return (
    matchingReaderAnchorNodes(block, element, head)[reading.occurrence] ?? null
  );
}

/** The elements of a saved reading's block in `row` with its tag and the
 *  fingerprint of its first characters, in tree order; none when the row does
 *  not draw the block. */
function savedReadingCandidates(
  row: Element,
  reading: Pick<
    SavedChatReaderAnchorReading,
    "blockId" | "tagName" | "headFingerprint"
  >,
): Element[] {
  const block = row.querySelector(
    `[data-block-id="${CSS.escape(reading.blockId)}"]`,
  );
  if (block === null) return [];
  return [block, ...block.querySelectorAll("*")].filter(
    (node) =>
      node.tagName === reading.tagName &&
      contentFingerprint(tailBlockHead(node)) === reading.headFingerprint,
  );
}

// Key this proof by the exact final save, after the canvas has swept the
// closed tile. A disk read, another view or a later save gets no shortcut.
// Keep measurements only, never a session, list, or transcript body.
interface ReadingBox {
  readonly width: number;
  readonly height: number;
  readonly rowWidth: number;
  readonly rowHeight: number;
}

interface ClosedPlace extends ReadingBox {
  readonly rows: readonly ReadingRow[] | null;
  readonly rule: number | undefined;
  readonly skeleton: WeakRef<object>;
  readonly stream: WeakRef<object>;
  readonly epoch: number;
  readonly index: number;
  readonly records: number;
  readonly count: number;
  readonly inset: number;
}

const closedPlaces = new WeakMap<SavedChatTabScrollState, ClosedPlace>();

function measuredReading(
  saved: SavedChatTabScrollState,
  list: LegendListRef | null,
  positionFromList: boolean,
): ReadingBox | null {
  // Only this row and its paragraph define the restored reading position.
  // Rows below it may correctly move down under a new unread marker.
  const key = saved.anchorMessageId;
  if (
    !list ||
    !key ||
    saved.mode !== "free-scrolling" ||
    list.getState().scrollAdjustPending !== 0
  )
    return null;
  const row = renderedRow(list, key);
  const viewport = list.getScrollableNode().getBoundingClientRect();
  if (!row || !viewport.height || !viewport.width) return null;
  const box = row.getBoundingClientRect();
  if (
    box.bottom <= viewport.top ||
    box.top >= viewport.bottom ||
    (!positionFromList &&
      Math.abs(box.top - viewport.top - saved.offset) > SAVED_READING_HELD_PX)
  )
    return null;
  const reading = saved.readerAnchorReading;
  if (reading) {
    const paragraph = savedReadingCandidates(row, reading).at(
      reading.occurrence,
    );
    if (
      !paragraph ||
      Math.abs(
        paragraph.getBoundingClientRect().top - box.top - reading.offsetInRow,
      ) > SAVED_READING_HELD_PX
    )
      return null;
  }
  return {
    width: viewport.width,
    height: viewport.height,
    rowWidth: box.width,
    rowHeight: box.height,
  };
}

// Never reveal on a DOM match alone. The pending restore can still move
// the row if the list's absolute target disagrees with the scroller.
function heldAtTarget(
  rows: readonly ReadingRow[],
  saved: SavedChatTabScrollState,
  list: LegendListRef,
) {
  const key = saved.anchorMessageId;
  const row = rows.find((item) => item.key === key);
  if (!row || !key) return false;
  const target = readingViewOffset(
    list,
    key,
    saved.offset,
    saved.readerAnchorReading ?? null,
  );
  return Math.abs(row.top - target) <= SAVED_READING_HELD_PX;
}

export function rememberClosedReading(
  saved: SavedChatTabScrollState,
  window: TranscriptWindow | null,
  list: LegendListRef | null,
  layout: ClosedLayout,
): void {
  if (!window?.screenStream || window.invalidated || !window.skeletonComplete)
    return;
  if (!list || !saved.anchorMessageId || saved.mode !== "free-scrolling")
    return;
  const rows = closedReadingRows(window, list, layout, false);
  if (rows && !heldAtTarget(rows, saved, list)) return;
  const box = measuredReading(saved, list, rows !== null);
  if (!box) return;
  closedPlaces.set(saved, {
    ...box,
    rows,
    rule: window.focused?.ruleVersion,
    skeleton: new WeakRef(window.skeleton),
    inset: layout.inset,
    stream: new WeakRef(window.screenStream),
    epoch: window.epoch,
    index: window.indexRevision,
    records: window.records.revision,
    count: window.rowCount,
  });
}

export function showsClosedReading(
  saved: SavedChatTabScrollState | null,
  window: TranscriptWindow | null,
  list: LegendListRef | null,
  layout: ClosedLayout,
): boolean {
  if (
    !saved ||
    !window?.screenStream ||
    window.invalidated ||
    !window.skeletonComplete
  )
    return false;
  const before = closedPlaces.get(saved);
  if (!before || !sameWindow(before, window) || before.inset !== layout.inset)
    return false;
  const box = measuredReading(saved, list, false);
  if (!box || !sameReadingBox(box, before) || !list) return false;
  if (!before.rows) return true;
  const rows = closedReadingRows(window, list, layout, true);
  return (
    rows !== null &&
    heldAtTarget(rows, saved, list) &&
    sameReadingRows(before.rows, rows)
  );
}

function sameWindow(before: ClosedPlace, window: TranscriptWindow) {
  return (
    before.stream.deref() === window.screenStream &&
    before.epoch === window.epoch &&
    before.index === window.indexRevision &&
    before.skeleton.deref() === window.skeleton &&
    before.count === window.rowCount &&
    before.rule === window.focused?.ruleVersion &&
    (before.rows !== null || before.records === window.records.revision)
  );
}

function sameReadingBox(box: ReadingBox, before: ReadingBox): boolean {
  return (
    box.width === before.width &&
    box.height === before.height &&
    box.rowWidth === before.rowWidth &&
    box.rowHeight === before.rowHeight
  );
}

/**
 * The view offset that places row `key` with the saved reading's element where
 * the reader read it: `viewOffset` itself unless the reading is of that row and
 * the row is rendered at another width than it was read at, which lays the
 * element out elsewhere in the row.
 */
export function readingViewOffset(
  list: RenderedRows | null,
  key: string,
  viewOffset: number,
  reading: SavedChatReaderAnchorReading | null,
): number {
  if (reading === null || reading.key !== key) return viewOffset;
  const row = renderedRow(list, key);
  if (row === null) return viewOffset;
  const rowBox = row.getBoundingClientRect();
  if (Math.abs(rowBox.width - reading.rowWidth) < SAVED_READING_SAME_WIDTH_PX) {
    return viewOffset;
  }
  const node = savedReadingCandidates(row, reading).at(reading.occurrence);
  if (node === undefined) return viewOffset;
  const shift =
    node.getBoundingClientRect().top - rowBox.top - reading.offsetInRow;
  return viewOffset - shift;
}

/** The reader's anchor, when it reads in row `key` and still describes the
 *  view; one taken before the reader's last move describes another, and has
 *  moved both its row and its element.
 *  - Its row stands where the anchor saw it: the reading is as it was taken,
 *    even when a width change has just reflowed the row and the list has not
 *    held the element yet.
 *  - Its element does: the list held it through a reflow by moving its row,
 *    so the reading is where the element sits in the row now, at the row's
 *    width now. */
function savedReaderAnchorReading(
  list: LegendListRef,
  scrollableNode: Element,
  capture: ChatTimelineReaderAnchorCapture | null | undefined,
  key: string | null,
): SavedChatReaderAnchorReading | null {
  const reading = capture?.reading;
  if (
    !reading ||
    key === null ||
    reading.element === null ||
    reading.blockId === null
  ) {
    return null;
  }
  const { rowId, segmentId } = reading.row;
  if ((segmentId === null ? rowId : `${rowId}#${segmentId}`) !== key) {
    return null;
  }
  const row = renderedRow(list, key);
  if (row === null) return null;
  const named = {
    blockId: reading.blockId,
    tagName: reading.element.tagName,
    headFingerprint: contentFingerprint(tailBlockHead(reading.element)),
  };
  const occurrence = savedReadingCandidates(row, named).indexOf(
    reading.element,
  );
  if (occurrence === -1) return null;
  const viewportTop = scrollableNode.getBoundingClientRect().top;
  const rowBox = row.getBoundingClientRect();
  if (
    Math.abs(rowBox.top - viewportTop - reading.row.screenTop) <=
    SAVED_READING_HELD_PX
  ) {
    return {
      key,
      ...named,
      occurrence,
      offsetInRow: reading.offsetInRow,
      rowWidth: reading.rowWidth,
    };
  }
  const elementTop = reading.element.getBoundingClientRect().top;
  if (
    Math.abs(elementTop - viewportTop - reading.screenOffset) >
    SAVED_READING_HELD_PX
  ) {
    return null;
  }
  return {
    key,
    ...named,
    occurrence,
    offsetInRow: elementTop - rowBox.top,
    rowWidth: rowBox.width,
  };
}

function captureChatReaderFallbacks(
  list: LegendListRef,
  scrollableNode: Element,
  capture: ChatTimelineReaderAnchorCapture | null | undefined,
  anchorMessageId: string | null,
): ReadonlyArray<{ readonly key: string; readonly offset: number }> {
  if (!capture) return [];
  const state = list.getState();
  const viewport = scrollableNode.getBoundingClientRect();
  return capture.rows
    .flatMap(({ rowId, segmentId }) => {
      const key = segmentId === null ? rowId : `${rowId}#${segmentId}`;
      const index = state.indexByKey(key);
      if (index === undefined || key === anchorMessageId) return [];
      const element: unknown = state.elementAtIndex(index);
      if (!(element instanceof Element)) return [];
      const box = element.getBoundingClientRect();
      return box.bottom > viewport.top && box.top < viewport.bottom
        ? [{ key, offset: box.top - viewport.top }]
        : [];
    })
    .sort((left, right) => Math.abs(left.offset) - Math.abs(right.offset));
}

function activityAnchorFor(row: TranscriptListRow | null) {
  if (row?.kind !== "hydrated") return undefined;
  const activity = row.activity;
  if (!activity || activity.content.kind === "thread") return undefined;
  const source = activity.line.conversations[0].parts[0];
  return {
    rowId: activitySourceId(source.row),
    part: activityPartKey(source),
    cards: activity.content.kind === "preview",
  };
}

/** A handoff may name a real event that this view draws inside a closed line.
 * Keep the event itself when its conversation is already open. */
function handedActivityLine(
  saved: SavedChatTabScrollState,
  targets: FoldedOutsideRows["targets"],
  keys: readonly string[],
): string | undefined {
  const key = saved.anchorMessageId;
  if (saved.standIns === undefined || !key || keys.includes(key))
    return undefined;
  const owner = saved.anchorRowKey ?? key;
  const part = key.startsWith(owner + "#")
    ? key.slice(owner.length + 1)
    : undefined;
  return activityLineForRow(targets, owner, part);
}

export function placeInActivityLine(
  saved: SavedChatTabScrollState | null,
  targets: FoldedOutsideRows["targets"],
  keys: readonly string[],
): SavedChatTabScrollState | null {
  if (saved?.mode !== "free-scrolling" || !targets.size) return null;
  const anchor = saved.activityAnchor;
  const line = anchor
    ? activityLineForRow(targets, anchor.rowId, anchor.part)
    : handedActivityLine(saved, targets, keys);
  if (!line) return null;
  const cards = line + ":cards";
  const key = anchor?.cards && keys.includes(cards) ? cards : line;
  const index = keys.indexOf(key);
  if (index < 0) return null;
  return {
    ...saved,
    anchorMessageId: key,
    anchorIndex: index,
    anchorRowKey: undefined,
    readerAnchorReading: anchor ? saved.readerAnchorReading : undefined,
  };
}

export function savedReaderAnchorFields(input: {
  readonly mode: ChatTabScrollMode;
  readonly row: TranscriptListRow | null;
  readonly list: LegendListRef;
  readonly node: Element;
  readonly capture: ChatTimelineReaderAnchorCapture | null | undefined;
  readonly key: string | null;
}): Pick<
  SavedChatTabScrollState,
  | "anchorRowKey"
  | "activityAnchor"
  | "readerAnchorFallbacks"
  | "readerAnchorReading"
> {
  const { mode, row, list, node, capture, key } = input;
  const owner =
    row?.kind === "hydrated" && row.part !== null
      ? { anchorRowKey: row.model.id }
      : {};
  if (mode !== "free-scrolling") return owner;
  const activityAnchor = activityAnchorFor(row);
  const readerAnchorFallbacks = captureChatReaderFallbacks(
    list,
    node,
    capture,
    key,
  );
  const readerAnchorReading = savedReaderAnchorReading(
    list,
    node,
    capture,
    key,
  );
  return {
    ...owner,
    ...(activityAnchor && { activityAnchor }),
    ...(readerAnchorFallbacks.length > 0 ? { readerAnchorFallbacks } : {}),
    ...(readerAnchorReading === null ? {} : { readerAnchorReading }),
  };
}

/** What `others` has of the nearest at or above `items[at]`, else below it. */
function nearestIn<Item extends { readonly id: string }>(
  others: ReadonlyArray<Item>,
  items: ReadonlyArray<Item>,
  at: number,
): Item | undefined {
  const isShared = ({ id }: Item) => others.some((other) => other.id === id);
  const nearest =
    items.findLast((item, index) => index <= at && isShared(item)) ??
    items.find(isShared);
  return others.find(({ id }) => id === nearest?.id);
}

/** A view's rows: every one its index lists, and those it holds. */
export interface ChatViewRows {
  readonly index: ReadonlyArray<RowSkeletonEntry | undefined>;
  readonly held: ReadonlyArray<{ readonly id: string }>;
}

/**
 * Whether every view draws the row, by its index entry: a message the person
 * wrote that is no reaction and no answer to a request.
 */
function isDrawnInEveryView(entry: RowSkeletonEntry): boolean {
  return (
    entry.role === "user" &&
    entry.sentByAgent !== true &&
    !isPersonReactionEntry(entry) &&
    requestIdOfAnswerMessage(entry.rowId) === null
  );
}

/**
 * Whether the rows held cannot say where the other view draws the reader of the
 * row at ordinal `row`: a row not held lies between it and the nearest one that
 * view draws of those held, at ordinal `picked`. One below the reader counts
 * only where every row above is held too.
 */
function isAcrossUnheldRows(
  rows: ChatViewRows,
  row: number | undefined,
  picked: number | undefined,
): boolean {
  if (row === undefined || picked === undefined) return false;
  const held = new Set(rows.held.map(({ id }) => id));
  const between = rows.index.slice(
    picked > row ? 0 : picked + 1,
    Math.max(picked, row),
  );
  return (
    between.findIndex(
      (entry) => entry === undefined || !held.has(entry.rowId),
    ) !== -1
  );
}

/**
 * The rows that can serve a place in the row at `at` of `index`, for a view to
 * take the first one it draws: those above, nearest first, then those below,
 * ending with the first one every view draws.
 */
function rowsStandingInAt(
  index: ChatViewRows["index"],
  at: number | undefined,
): readonly string[] | null {
  if (at === undefined) return null;
  const nearest = [
    ...index.slice(0, at).reverse(),
    ...index.slice(at + 1),
  ].flatMap((entry) => (entry === undefined ? [] : [entry]));
  const sure = nearest.findIndex(isDrawnInEveryView);
  return nearest
    .slice(0, sure === -1 ? nearest.length : sure + 1)
    .map(({ rowId }) => rowId);
}

/**
 * `place` left in the reader's own row, `owner`, with the rows around it that
 * an index lists standing in: `null` where none lists the row.
 */
function placeInOwnRow(
  place: SavedChatTabScrollState,
  owner: string,
  standIns: readonly string[] | null,
): SavedChatTabScrollState {
  if (standIns === null) return { ...place, standIns: place.standIns ?? [] };
  return {
    ...place,
    anchorRowKey: owner,
    readerAnchorFallbacks: undefined,
    standIns,
  };
}

/** A header and its cards exist only in Focused. Hand Detailed their
 * source even if its body or its position in the index is still loading. */
function activitySourcePlace(
  place: SavedChatTabScrollState,
  { rowId, part }: NonNullable<SavedChatTabScrollState["activityAnchor"]>,
  index: ChatViewRows["index"],
): SavedChatTabScrollState {
  const ordinal = skeletonOrdinalByRowId(index).get(rowId);
  return {
    mode: place.mode,
    anchorMessageId: part === rowId ? rowId : `${rowId}#${part}`,
    anchorRowKey: rowId,
    anchorIndex: ordinal ?? null,
    offset: place.offset,
    standIns: rowsStandingInAt(index, ordinal) ?? [],
  };
}

/**
 * A place in the view that draws `shown` of its `rows`, for the view that draws
 * `others`: at the block being read or the nearest there. `null` if it names no
 * place.
 *
 * The rows held tell what the other view draws of them only. Where the nearest
 * one lies across a row not held, the place stays in the reader's row and names
 * the rows around it, and the view that opens takes the first its own index
 * draws.
 */
export function placeInOtherView(
  place: SavedChatTabScrollState,
  shown: ReadonlyArray<ChatMessageModel>,
  others: ReadonlyArray<ChatMessageModel>,
  rows: ChatViewRows,
): SavedChatTabScrollState | null {
  const { anchorMessageId, readerAnchorReading: reading } = place;
  if (anchorMessageId === null)
    return place.mode === "following-end" ? place : null;
  if (place.activityAnchor)
    return activitySourcePlace(place, place.activityAnchor, rows.index);
  const owner = place.anchorRowKey ?? anchorMessageId;
  const at = shown.findIndex(({ id }) => id === owner);
  const message = nearestIn(others, shown, at);
  const ordinalOf = skeletonOrdinalByRowId(rows.index);
  const row = ordinalOf.get(owner);
  const standIns = rowsStandingInAt(rows.index, row);
  // A message that is not loaded has one name in both views.
  if (
    at === -1 ||
    message === undefined ||
    isAcrossUnheldRows(rows, row, ordinalOf.get(message.id))
  )
    return placeInOwnRow(place, owner, standIns);
  const isBelow = shown.slice(at + 1).some(({ id }) => id === message.id);
  const { segments } = shown[at];
  const readAt = segmentReadAt(
    segments,
    reading?.blockId ?? null,
    anchorMessageId.slice(owner.length + 1),
  );
  const block =
    nearestIn(message.segments, segments, readAt) ??
    message.segments.at(isBelow ? 0 : -1);
  // The list that opens says which part of the turn draws the block
  // (`placeInDrawnPart`): what the Focused view holds of a turn can be cut
  // into other parts.
  const key =
    message.role === "assistant" && block !== undefined
      ? `${message.id}#${block.id}`
      : message.id;
  const offset = Math.max(place.offset, 0);
  const above = shown.slice(Math.max(at - 50, 0), at).reverse();
  return {
    ...place,
    anchorMessageId: key,
    anchorRowKey: message.id,
    offset,
    readerAnchorFallbacks: undefined,
    // Focused can still join this row into one above it.
    standIns: standIns ?? above.map(({ id }) => id),
    // No row is 0 wide, so the paragraph is looked for at any width.
    readerAnchorReading: reading && {
      ...reading,
      key,
      offsetInRow: reading.offsetInRow + place.offset - offset,
      rowWidth: 0,
    },
  };
}

/**
 * The segment with the block being read. Without one, the place is at the start
 * of `part`: the key of a turn's later part ends in the block it starts with,
 * and a block inside an earlier segment can have the same id.
 */
function segmentReadAt(
  segments: ChatMessageModel["segments"],
  blockId: string | null,
  part: string,
): number {
  if (blockId === null) {
    const start = segments.findIndex((segment) => startsPart(segment, part));
    if (start !== -1) return start;
  }
  return segments.findIndex((segment) =>
    segmentContainsBlockId(segment, blockId ?? part),
  );
}

/**
 * `saved` at the part of its turn that draws the block its anchor ends in:
 * `saved` itself where the anchor names that part, `null` where the anchor ends
 * in no block or none of `messages`, a view's drawn rows, holds it. A part the
 * view saved itself is looked for in its own row only.
 */
export function placeInDrawnPart(
  saved: SavedChatTabScrollState,
  messages: ReadonlyArray<ChatMessageModel>,
): SavedChatTabScrollState | null {
  const { anchorMessageId, readerAnchorReading } = saved;
  const owner = savedChatTabAnchorRowKey(
    saved,
    messages.map(({ id }) => id),
  );
  if (owner === null || !anchorMessageId?.startsWith(`${owner}#`)) return null;
  const blockId = anchorMessageId.slice(owner.length + 1);
  const drawnBy = turnMessageWithBlock(
    saved.standIns === undefined
      ? messages.filter(({ id }) => id === owner)
      : messages,
    owner,
    blockId,
  );
  if (drawnBy === null) return null;
  const key = chatTimelineRowKeyForBlock(messages, drawnBy, blockId, true);
  if (key === anchorMessageId) return saved;
  return {
    ...saved,
    anchorMessageId: key,
    anchorRowKey: drawnBy,
    readerAnchorReading: readerAnchorReading && { ...readerAnchorReading, key },
  };
}

/** Pre-collapse inset from a Courier row's outer top to its message body,
 *  paired with the visible outer offset captured at the same instant. */
export interface SavedCourierAnchorBodyInset {
  readonly key: string;
  readonly outerOffset: number;
  readonly insetPx: number;
}

const COURIER_DIRECT_LINE_SELECTOR =
  "[data-courier-exchange-line], [data-courier-documents-line], [data-courier-skill-line]";

function resolveCourierLinesOnlyAnchor(
  rowRoot: Element | null,
): Element | null {
  if (rowRoot === null) return null;
  let firstLine: Element | null = null;
  for (
    let child = rowRoot.firstElementChild;
    child !== null;
    child = child.nextElementSibling
  ) {
    if (child.matches(COURIER_DIRECT_LINE_SELECTOR)) {
      firstLine ??= child;
      continue;
    }
    if (
      child.tagName === "SPAN" ||
      child.hasAttribute("data-legend-list-anchor-skip") ||
      child.hasAttribute("data-unread-divider")
    ) {
      continue;
    }
    return null;
  }
  return firstLine;
}

function resolveCourierRowBodyAnchor(row: Element): Element | null {
  const courierRow = row.matches("[data-courier-row-box]")
    ? row
    : row.querySelector("[data-courier-row-box]");
  if (courierRow === null) return null;
  return (
    courierRow.querySelector("[data-courier-bubble-box]") ??
    courierRow.querySelector("[data-courier-bubble-group]") ??
    resolveCourierLinesOnlyAnchor(courierRow.querySelector("[data-row-key]"))
  );
}

function measureCourierRowBodyInset(
  list: RenderedRows | null,
  key: string,
): number | null {
  const row = renderedRow(list, key);
  if (row === null) return null;
  const body = resolveCourierRowBodyAnchor(row);
  if (body === null) return null;
  const rowBox = row.getBoundingClientRect();
  const bodyBox = body.getBoundingClientRect();
  if (rowBox.height <= 0 || bodyBox.height <= 0) return null;
  return bodyBox.top - rowBox.top;
}

export function captureCourierAnchorBodyInset(input: {
  readonly courierSkin: boolean;
  readonly list: RenderedRows | null;
  readonly mode: ChatTabScrollMode;
  readonly key: string | null;
  readonly outerOffset: number;
}): SavedCourierAnchorBodyInset | null {
  const { courierSkin, list, mode, key, outerOffset } = input;
  if (
    !courierSkin ||
    mode !== "free-scrolling" ||
    key === null ||
    !Number.isFinite(outerOffset)
  ) {
    return null;
  }
  const insetPx = measureCourierRowBodyInset(list, key);
  return insetPx === null ? null : { key, outerOffset, insetPx };
}

export function savedCourierBodyInsetFor(
  saved: SavedCourierAnchorBodyInset | null,
  key: string | null,
  outerOffset: number,
  restoresBody: boolean,
): number | null {
  return restoresBody &&
    saved !== null &&
    key !== null &&
    saved.key === key &&
    saved.outerOffset === outerOffset
    ? saved.insetPx
    : null;
}

export function courierReplayViewOffset(
  list: RenderedRows | null,
  key: string,
  viewOffset: number,
  savedBodyInset: number | null | undefined,
): number {
  if (savedBodyInset === null || savedBodyInset === undefined) {
    return viewOffset;
  }
  const currentBodyInset = measureCourierRowBodyInset(list, key);
  if (currentBodyInset === null) return viewOffset;
  return viewOffset + (savedBodyInset - currentBodyInset);
}
