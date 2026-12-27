import {
  activityLineForRow,
  activityPartTargetKey,
} from "@/components/courier/outside-fold-open";
import type { FoldedOutsideRows } from "@/components/courier/courier-outside-folds";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import {
  isUnplacedRowKey,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";

/**
 * # The run of transcript rows the list is given
 *
 * The transcript list places every row it holds inside one container as tall
 * as all of them together, and the browser caps how tall an element can be:
 * 16,777,216 px at 100% zoom in Chromium, less at higher zoom. Rows placed past
 * the cap all report the cap as their position, so a long enough chat stops
 * scrolling at a fixed row and its later rows cannot be reached.
 *
 * So the list is never given the whole chat. It is given a contiguous SLICE of
 * the chat's rows, bounded in pixels, that re-centres on the reading position
 * as the reader moves and is re-seated when something jumps to a row outside
 * it. A chat that fits the bound is one slice from its first row to its last,
 * which is exactly what the list held before.
 *
 * A pure module, like `transcript-window.ts`: every operation takes the chat's
 * rows and returns a slice, so the arithmetic is testable without a renderer.
 * The slice is per mounted transcript (two tiles on one chat read different
 * places), and `chat-messages.tsx` holds it.
 *
 * ## A slice is held by row, not by index
 *
 * Indexes into the chat's rows move under it: a send appends, a reindex
 * renames, a steer splits a turn into parts. Each end of the slice is the row
 * it stops at, resolved again against every new set of rows. A row that is
 * gone (a reindex renamed an unplaced row to its real id) is replaced by the
 * nearest row at or inside its ordinal, which every placed row carries.
 */

/** One end of a slice: the row it stops at, and how to find it again. */
interface TranscriptRowSliceEdge {
  readonly key: string;
  /**
   * The row's place in the transcript, used only when its key is gone. `null`
   * for a row that owns no place (a pending send, the live turn).
   */
  readonly ordinal: number | null;
  /**
   * Its index when the edge was set, checked before any search: rows are
   * appended past it far more often than inserted before it, so this is
   * almost always still right and spares a scan per streaming token.
   */
  readonly indexHint: number;
  readonly activitySource?: string;
}

export interface TranscriptRowSlice {
  /** The slice's first row, or `null` for the chat's first row. */
  readonly first: TranscriptRowSliceEdge | null;
  /**
   * The slice's last row, or `null` for the chat's last row, whatever that
   * becomes: rows appended later join a slice that ends at the tail.
   */
  readonly last: TranscriptRowSliceEdge | null;
}

export const WHOLE_TRANSCRIPT_SLICE: TranscriptRowSlice = {
  first: null,
  last: null,
};

export interface ResolvedTranscriptRowSlice {
  /** Index of the slice's first row in the chat's rows. */
  readonly start: number;
  /** Index one past its last row. */
  readonly end: number;
  /** Whether the list's top is the chat's top. */
  readonly touchesHead: boolean;
  /** Whether the list's bottom is the chat's bottom, live rows included. */
  readonly touchesTail: boolean;
}

/**
 * How much the list may hold, from the browser's measured height cap.
 *
 * Every figure is a share of the cap, and each share has one job:
 *
 * - `limit`, half the cap, is when a slice is trimmed. Rows outside the list
 *   enter it at ESTIMATED heights and are measured only once drawn, so the
 *   other half is headroom for estimates that came in short before a rebalance
 *   replaces them with measurements.
 * - `span`, half the limit, is what a seat or rebalance aims for around the
 *   reading position. Measured growth can double it before the limit trims.
 * - `margin`, a quarter of the span, is how near an edge that is not the
 *   chat's edge the reader comes before the slice re-centres. A re-centred
 *   reader stands half a span from each edge, so they cross a quarter of a
 *   span between slides: at 100% zoom about a million pixels, far more than a
 *   fling covers, which is what lets a slide wait for the scroll to rest.
 */
export interface TranscriptRowSliceBudget {
  readonly limit: number;
  readonly span: number;
  readonly margin: number;
}

/**
 * `null` when nothing caps the list: a test environment that lays nothing out
 * measures no cap, and a list with no cap holds the whole chat.
 */
export function transcriptRowSliceBudget(
  heightCap: number,
): TranscriptRowSliceBudget | null {
  if (!Number.isFinite(heightCap) || heightCap <= 0) return null;
  const limit = heightCap / 2;
  const span = limit / 2;
  return { limit, span, margin: span / 4 };
}

function edgeAt(
  rows: readonly TranscriptListRow[],
  index: number,
): TranscriptRowSliceEdge {
  const row = rows[index];
  const activity = row.kind === "hydrated" ? row.activity : undefined;
  const edge = { key: row.key, ordinal: row.ordinal, indexHint: index };
  if (!activity || activity.content.kind === "thread") return edge;
  return {
    ...edge,
    activitySource: activityPartTargetKey(
      activity.line.conversations[0].parts[0],
    ),
  };
}

function locateFirst(
  rows: readonly TranscriptListRow[],
  edge: TranscriptRowSliceEdge,
): number {
  const exact = locateKey(rows, edge);
  if (exact !== -1) return exact;
  const { ordinal } = edge;
  if (ordinal !== null) {
    const index = rows.findIndex(
      (row) => row.ordinal !== null && row.ordinal >= ordinal,
    );
    if (index !== -1) return index;
  }
  return Math.min(edge.indexHint, rows.length - 1);
}

function locateLast(
  rows: readonly TranscriptListRow[],
  edge: TranscriptRowSliceEdge,
): number {
  const exact = locateKey(rows, edge);
  if (exact !== -1) return exact;
  const { ordinal } = edge;
  if (ordinal !== null) {
    const index = rows.findLastIndex(
      (row) => row.ordinal !== null && row.ordinal <= ordinal,
    );
    if (index !== -1) return index;
  }
  return Math.min(edge.indexHint, rows.length - 1);
}

function locateKey(
  rows: readonly TranscriptListRow[],
  edge: TranscriptRowSliceEdge,
): number {
  if (rows[edge.indexHint]?.key === edge.key) return edge.indexHint;
  return rows.findIndex((row) => row.key === edge.key);
}

/** Where a slice stands in this set of rows. Never empty for a non-empty chat. */
export function resolveTranscriptRowSlice(
  rows: readonly TranscriptListRow[],
  slice: TranscriptRowSlice,
): ResolvedTranscriptRowSlice {
  if (rows.length === 0) {
    return { start: 0, end: 0, touchesHead: true, touchesTail: true };
  }
  const start = slice.first === null ? 0 : locateFirst(rows, slice.first);
  const lastIndex =
    slice.last === null ? rows.length - 1 : locateLast(rows, slice.last);
  // A reindex can move both ends past each other; the slice then keeps its
  // first row rather than vanishing.
  const end = Math.max(start, lastIndex) + 1;
  return {
    start,
    end,
    touchesHead: start === 0,
    touchesTail: end === rows.length,
  };
}

/** The rows the list is given: the chat's own array when the slice is all of it. */
export function transcriptRowSliceRows(
  rows: readonly TranscriptListRow[],
  resolved: ResolvedTranscriptRowSlice,
): readonly TranscriptListRow[] {
  if (resolved.start === 0 && resolved.end === rows.length) return rows;
  return rows.slice(resolved.start, resolved.end);
}

/**
 * A slice around `anchorIndex`: rows above it until `reach.above` pixels, the
 * anchor and rows below it until `reach.below` pixels, or the chat's ends.
 */
function seatTranscriptRowSlice(
  rows: readonly TranscriptListRow[],
  anchorIndex: number,
  heightOf: (index: number) => number,
  reach: { readonly above: number; readonly below: number },
): TranscriptRowSlice {
  if (rows.length === 0) return WHOLE_TRANSCRIPT_SLICE;
  const { above, below } = reach;
  const anchor = Math.max(0, Math.min(anchorIndex, rows.length - 1));
  let start = anchor;
  let aboveHeight = 0;
  while (start > 0 && aboveHeight < above) {
    start -= 1;
    aboveHeight += heightOf(start);
  }
  let end = anchor;
  let belowHeight = 0;
  while (end < rows.length && (end === anchor || belowHeight < below)) {
    belowHeight += heightOf(end);
    end += 1;
  }
  return {
    first: start === 0 ? null : edgeAt(rows, start),
    last: end === rows.length ? null : edgeAt(rows, end - 1),
  };
}

/** A slice reaching the chat's last row, a span tall. */
export function seatTranscriptRowSliceAtTail(
  rows: readonly TranscriptListRow[],
  heightOf: (index: number) => number,
  budget: TranscriptRowSliceBudget,
): TranscriptRowSlice {
  return seatTranscriptRowSlice(rows, rows.length - 1, heightOf, {
    above: budget.span,
    below: Number.POSITIVE_INFINITY,
  });
}

/** A slice from the chat's first row, a span tall. */
export function seatTranscriptRowSliceAtHead(
  rows: readonly TranscriptListRow[],
  heightOf: (index: number) => number,
  budget: TranscriptRowSliceBudget,
): TranscriptRowSlice {
  return seatTranscriptRowSlice(rows, 0, heightOf, {
    above: 0,
    below: budget.span,
  });
}

/** A slice a span tall with `index` at its middle. */
export function seatTranscriptRowSliceAround(
  rows: readonly TranscriptListRow[],
  index: number,
  heightOf: (index: number) => number,
  budget: TranscriptRowSliceBudget,
): TranscriptRowSlice {
  return seatTranscriptRowSlice(rows, index, heightOf, {
    above: budget.span / 2,
    below: budget.span / 2,
  });
}

/** What the list shows of the slice, in its scroll node's coordinates. */
export interface TranscriptRowSliceView {
  /** The viewport's top, from the top of the list's content. */
  readonly scroll: number;
  readonly viewportHeight: number;
  /** The height of the list's content: the slice's rows. */
  readonly contentHeight: number;
  /** The list index of the first row in view, which a re-centre centres on. */
  readonly firstVisibleIndex: number;
}

export interface TranscriptRowSlicePlan {
  readonly slice: TranscriptRowSlice;
  /**
   * The reader stands at an edge of the list that is not an edge of the chat
   * and cannot move further: the slice has to move now rather than when the
   * scroll rests.
   */
  readonly urgent: boolean;
}

/** The 1px tolerance the follow latch's own strict bottom uses. */
const EDGE_EPSILON_PX = 1;

/**
 * The slice the list should hold next, or `null` to keep the one it has.
 *
 * A following reader's slice reaches the tail and is trimmed from the top
 * when it outgrows the limit. A detached reader's slice re-centres on them
 * when they come within the margin of an edge that is not the chat's, or when
 * it outgrows the limit.
 */
export function planTranscriptRowSlice(input: {
  readonly rows: readonly TranscriptListRow[];
  readonly resolved: ResolvedTranscriptRowSlice;
  readonly view: TranscriptRowSliceView;
  readonly heightOf: (chatIndex: number) => number;
  readonly budget: TranscriptRowSliceBudget;
  readonly following: boolean;
}): TranscriptRowSlicePlan | null {
  const { rows, resolved, view, heightOf, budget, following } = input;
  if (rows.length === 0) return null;
  if (following) {
    if (resolved.touchesTail && view.contentHeight <= budget.limit) return null;
    return changed(
      rows,
      resolved,
      seatTranscriptRowSliceAtTail(rows, heightOf, budget),
      true,
    );
  }
  const viewBottom = view.scroll + view.viewportHeight;
  const distanceToTop = view.scroll;
  const distanceToBottom = view.contentHeight - viewBottom;
  const nearTop = !resolved.touchesHead && distanceToTop < budget.margin;
  const nearBottom = !resolved.touchesTail && distanceToBottom < budget.margin;
  const overLimit = view.contentHeight > budget.limit;
  if (!nearTop && !nearBottom && !overLimit) return null;
  const slice = seatTranscriptRowSlice(
    rows,
    resolved.start + view.firstVisibleIndex,
    heightOf,
    { above: budget.span / 2, below: budget.span / 2 + view.viewportHeight },
  );
  const urgent =
    (nearTop && distanceToTop <= EDGE_EPSILON_PX) ||
    (nearBottom && distanceToBottom <= EDGE_EPSILON_PX);
  return changed(rows, resolved, slice, urgent);
}

function changed(
  rows: readonly TranscriptListRow[],
  resolved: ResolvedTranscriptRowSlice,
  slice: TranscriptRowSlice,
  urgent: boolean,
): TranscriptRowSlicePlan | null {
  const next = resolveTranscriptRowSlice(rows, slice);
  if (next.start === resolved.start && next.end === resolved.end) return null;
  return { slice, urgent };
}

function pinnedIndicesInSlice(
  rows: readonly TranscriptListRow[],
  resolved: ResolvedTranscriptRowSlice,
  pinnedKeys: readonly string[],
): { readonly min: number; readonly max: number } | null {
  if (pinnedKeys.length === 0 || resolved.end <= resolved.start) return null;
  const pinned = new Set(pinnedKeys);
  let min = -1;
  let max = -1;
  for (let index = resolved.start; index < resolved.end; index += 1) {
    if (!pinned.has(rows[index].key)) continue;
    if (min === -1) min = index;
    max = index;
  }
  return min === -1 ? null : { min, max };
}

/**
 * Whether any window-global pinned row (`useFullscreenPinnedRowKeys`) lives
 * inside this list's currently mounted slice.
 */
export function hasPinnedRowInTranscriptRowSlice(
  rows: readonly TranscriptListRow[],
  resolved: ResolvedTranscriptRowSlice,
  pinnedKeys: readonly string[],
): boolean {
  return pinnedIndicesInSlice(rows, resolved, pinnedKeys) !== null;
}

/** The row an edge named can now be inside a closed line. Even a placeholder
 * that had only an ordinal at mount has an identity once its index arrives. */
export function foldedSliceEdges(
  rows: readonly TranscriptListRow[],
  slice: TranscriptRowSlice,
  skeleton: TranscriptWindow["skeleton"],
  targets: FoldedOutsideRows["targets"],
): TranscriptRowSlice {
  const replace = (edge: TranscriptRowSliceEdge | null) => {
    if (!edge) return null;
    const key =
      edge.ordinal !== null && isUnplacedRowKey(edge.key)
        ? skeleton[edge.ordinal]?.rowId
        : (edge.activitySource ?? edge.key);
    const target = key && activityLineForRow(targets, key, undefined);
    if (!target || locateKey(rows, edge) !== -1) return edge;
    return { ...edge, key: target };
  };
  return { first: replace(slice.first), last: replace(slice.last) };
}

// A slice can have an edge inside hundreds of unnamed slots which later
// become one activity line. A list shorter than its viewport cannot scroll
// to trigger a slide, so include neighbours before giving it to the list.
export function fillFoldedSlice(input: {
  rows: readonly TranscriptListRow[];
  resolved: ResolvedTranscriptRowSlice;
  heightOf: (index: number) => number;
  budget: TranscriptRowSliceBudget;
  minimumRows: number;
}): ResolvedTranscriptRowSlice {
  const { rows, resolved, heightOf, budget, minimumRows } = input;
  let { start, end } = resolved;
  if (end - start >= minimumRows) return resolved;
  let height = rangeHeight(start, end, heightOf);
  while (
    end - start < minimumRows &&
    height < budget.span &&
    (start > 0 || end < rows.length)
  ) {
    if (start > 0) height += heightOf(--start);
    if (end < rows.length && height < budget.span) height += heightOf(end++);
  }
  return {
    start,
    end,
    touchesHead: start === 0,
    touchesTail: end === rows.length,
  };
}

function rangeHeight(
  start: number,
  end: number,
  heightOf: (chatIndex: number) => number,
): number {
  let total = 0;
  for (let index = start; index < end; index += 1) {
    total += heightOf(index);
  }
  return total;
}

/**
 * Ensures an explicit slice move keeps every pinned row mounted in `current`
 * (an open comment draft composer or fullscreen overlay) inside the new slice
 * while staying within `budget.limit`.
 *
 * Returns `candidate` unchanged when this list holds no pinned row or
 * `candidate` already contains them all; expands (and trims past `targetIndex`
 * if needed) when both the target and all mounted pinned rows fit within
 * `budget.limit`; returns `null` when no slice under `budget.limit` can keep
 * them mounted together.
 */
export function constrainTranscriptRowSliceForPinnedRows(input: {
  readonly rows: readonly TranscriptListRow[];
  readonly current: ResolvedTranscriptRowSlice;
  readonly candidate: TranscriptRowSlice;
  readonly targetIndex: number;
  readonly pinnedKeys: readonly string[];
  readonly heightOf: (chatIndex: number) => number;
  readonly budget: TranscriptRowSliceBudget;
}): TranscriptRowSlice | null {
  const {
    rows,
    current,
    candidate,
    targetIndex,
    pinnedKeys,
    heightOf,
    budget,
  } = input;
  if (rows.length === 0) return candidate;
  const pinnedSpan = pinnedIndicesInSlice(rows, current, pinnedKeys);
  if (pinnedSpan === null) return candidate;
  const resolvedCandidate = resolveTranscriptRowSlice(rows, candidate);
  if (
    resolvedCandidate.start <= pinnedSpan.min &&
    resolvedCandidate.end > pinnedSpan.max
  ) {
    return candidate;
  }
  const target = Math.max(0, Math.min(targetIndex, rows.length - 1));
  const requiredStart = Math.min(target, pinnedSpan.min);
  const requiredEnd = Math.max(target, pinnedSpan.max) + 1;
  if (rangeHeight(requiredStart, requiredEnd, heightOf) > budget.limit) {
    return null;
  }
  let start = Math.min(resolvedCandidate.start, requiredStart);
  let end = Math.max(resolvedCandidate.end, requiredEnd);
  let total = rangeHeight(start, end, heightOf);
  while (total > budget.limit && (start < requiredStart || end > requiredEnd)) {
    const canTrimStart = start < requiredStart;
    const canTrimEnd = end > requiredEnd;
    if (
      canTrimStart &&
      (!canTrimEnd || requiredStart - start >= end - requiredEnd)
    ) {
      total -= heightOf(start);
      start += 1;
    } else {
      end -= 1;
      total -= heightOf(end);
    }
  }
  return {
    first: start === 0 ? null : edgeAt(rows, start),
    last: end === rows.length ? null : edgeAt(rows, end - 1),
  };
}
