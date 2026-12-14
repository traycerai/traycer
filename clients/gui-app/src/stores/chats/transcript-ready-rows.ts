import { TRANSCRIPT_RANGE_MAX_BYTES } from "@traycer/protocol/persistence/chat-transcript/read-range";
import type {
  TranscriptListRow,
  TranscriptRowView,
} from "@/stores/chats/transcript-list-rows";
import {
  EAGER_TAIL_ROW_COUNT,
  type OrdinalRange,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import { TRANSCRIPT_WINDOW_MAX_BYTES } from "@/stores/replica-memory/budget-limits";

/**
 * # The bots view lists only what it can draw
 *
 * The bots view of a bot's chat draws a projection: most rows of a bot's
 * transcript are its own work and draw nothing. Until a row's body loads,
 * only its index entry speaks for it, and the entry settles the question for
 * a few kinds of rows only. So the list never holds a row it cannot draw yet.
 * It holds one STRETCH of the transcript: a run of rows each of which is
 * loaded, or known to draw nothing. Where a row is still undecided the
 * stretch ends, and the list shows its loading there, at its top or its
 * bottom, never between two messages. The stretch grows as the rows past its
 * edges load ({@link readyStretchEdges}); a jump to a row in another stretch
 * swaps the whole list to that one.
 *
 * One exception, the live edge: undecided rows among the transcript's last
 * {@link EAGER_TAIL_ROW_COUNT} rows, which the store loads first, do not end
 * the stretch. A person's new message or a streaming reply below them must
 * not wait for them; one of them that turns out to draw appears in its place
 * at the bottom.
 *
 * An old chat's classic part is drawn like the full transcript and keeps its
 * placeholders.
 */
export interface TranscriptReadyStretch {
  /** What the list draws, in transcript order. */
  readonly rows: readonly TranscriptListRow[];
  /** The undecided row right above the stretch; `null` at the start. */
  readonly loadingAbove: number | null;
  /** The undecided row right below the stretch; `null` at the end. */
  readonly loadingBelow: number | null;
  /** Whether the stretch's bottom is the transcript's end. */
  readonly reachesEnd: boolean;
  /**
   * The ordinals inside the stretch the view leaves out because they draw
   * nothing, ascending. Undecided rows of the live edge are not among them.
   */
  readonly omittedOrdinals: readonly number[];
}

/**
 * The transcript's stretches, in order. The last is the one at the end, and
 * is there even when it draws nothing yet.
 *
 * @param rows What {@link transcriptListRows} built for the chat.
 * @param rowCount The transcript's length.
 */
export function transcriptReadyStretches(input: {
  readonly rows: readonly TranscriptListRow[];
  readonly view: TranscriptRowView;
  readonly rowCount: number;
}): readonly TranscriptReadyStretch[] {
  const { rows, view, rowCount } = input;
  const liveEdgeFrom = Math.max(0, rowCount - EAGER_TAIL_ROW_COUNT);
  const classicEnd = rows[0]?.kind === "fold" ? rows[0].ordinalEnd : 0;
  const stretches: TranscriptReadyStretch[] = [];
  let drawn: TranscriptListRow[] = [];
  let omitted: number[] = [];
  let loadingAbove: number | null = null;
  // The lowest ordinal no row has spoken for yet. An ordinal the rows skip
  // was left out of them because it draws nothing: a held body the view
  // withholds, or a person's reaction.
  let next = classicEnd;
  const close = (loadingBelow: number | null): void => {
    stretches.push({
      rows: drawn,
      loadingAbove,
      loadingBelow,
      reachesEnd: loadingBelow === null,
      omittedOrdinals: omitted,
    });
  };
  for (const row of rows) {
    if (row.ordinal === null || row.ordinal < classicEnd) {
      drawn.push(row);
      continue;
    }
    const { ordinal } = row;
    for (let skipped = next; skipped < ordinal; skipped += 1) {
      omitted.push(skipped);
    }
    next = Math.max(next, ordinal + 1);
    if (row.kind !== "placeholder") {
      drawn.push(row);
      continue;
    }
    if (
      view.withheldRowIds.has(row.key) ||
      (row.entry !== null && view.hidesIndexedRow(row.entry))
    ) {
      omitted.push(ordinal);
      continue;
    }
    if (ordinal >= liveEdgeFrom) continue;
    // A run between two undecided rows that draws nothing is no stretch.
    if (drawn.length > 0) close(ordinal);
    drawn = [];
    omitted = [];
    loadingAbove = ordinal;
  }
  for (let skipped = next; skipped < rowCount; skipped += 1) {
    omitted.push(skipped);
  }
  close(null);
  return stretches;
}

/** The row the bots view's list is placed by. */
export interface TranscriptReadyAnchor {
  /** The row the reader is on, or that a jump or a restore lands on. */
  readonly rowId: string;
  /**
   * Show nothing but loading while the index names the row and its body has
   * not come, rather than another stretch: a restore opens where the reader
   * left, without passing the end first.
   */
  readonly waitWhileCold: boolean;
}

export type TranscriptReadyPick =
  | { readonly kind: "stretch"; readonly stretch: TranscriptReadyStretch }
  | {
      readonly kind: "waiting";
      /** The row's place, `null` while the index has not reached it. */
      readonly ordinal: number | null;
    };

/**
 * The stretch the list shows: the one that holds the anchor, the end's when
 * there is none. A row that draws nothing is held by the stretch around its
 * ordinal. A row the index names but no stretch holds is still loading:
 * waited for when the anchor asks, else stood in for by the nearest stretch.
 *
 * @param anchor With its place in the transcript, `null` when the index does
 * not name it, and whether the index names every row yet.
 */
export function pickTranscriptReadyStretch(
  stretches: readonly TranscriptReadyStretch[],
  anchor:
    | (TranscriptReadyAnchor & {
        readonly ordinal: number | null;
        readonly indexComplete: boolean;
      })
    | null,
): TranscriptReadyPick {
  const last = stretches[stretches.length - 1];
  if (anchor === null) return { kind: "stretch", stretch: last };
  const holder = stretches.find((stretch) =>
    stretch.rows.some(
      (row) =>
        row.kind === "hydrated" &&
        (row.key === anchor.rowId || row.model.id === anchor.rowId),
    ),
  );
  if (holder !== undefined) return { kind: "stretch", stretch: holder };
  const { ordinal } = anchor;
  if (ordinal === null) {
    return anchor.waitWhileCold && !anchor.indexComplete
      ? { kind: "waiting", ordinal: null }
      : { kind: "stretch", stretch: last };
  }
  const around = stretches.find(
    (stretch) =>
      (stretch.loadingAbove === null || ordinal > stretch.loadingAbove) &&
      (stretch.loadingBelow === null || ordinal < stretch.loadingBelow),
  );
  if (around !== undefined) return { kind: "stretch", stretch: around };
  if (anchor.waitWhileCold) return { kind: "waiting", ordinal };
  let nearest = last;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const stretch of stretches) {
    const distance =
      stretch.loadingAbove !== null && ordinal <= stretch.loadingAbove
        ? stretch.loadingAbove - ordinal
        : ordinal - (stretch.loadingBelow ?? ordinal);
    if (distance <= nearestDistance) {
      nearest = stretch;
      nearestDistance = distance;
    }
  }
  return { kind: "stretch", stretch: nearest };
}

/**
 * How much of an edge's hidden rows loads by itself: after this many bytes
 * of rows that draw nothing, with nothing found to show, the edge waits for
 * the reader to ask for more. It is the per-chat budget, so a run of hidden
 * work loaded at an edge never holds more than one budget's worth.
 */
export const READY_EDGE_HIDDEN_SCAN_BYTES = TRANSCRIPT_WINDOW_MAX_BYTES;

/**
 * What a row is expected to cost to load: the index's size, or, for a row the
 * index has not described yet, a share that lets twenty of them make a range.
 */
function expectedRowBytes(window: TranscriptWindow, ordinal: number): number {
  return (
    window.skeleton[ordinal]?.byteLength ??
    Math.ceil(TRANSCRIPT_RANGE_MAX_BYTES / EAGER_TAIL_ROW_COUNT)
  );
}

/** One edge of the shown stretch, from the stretch's own view. */
export interface ReadyStretchEdge {
  /**
   * `loading`: rows past it are loading or will as the reader reaches it.
   * `paused`: it has loaded {@link READY_EDGE_HIDDEN_SCAN_BYTES} of rows that
   * draw nothing, past the reader's allowance, and waits to be asked.
   */
  readonly state: "none" | "loading" | "paused";
  /** The rows past it to load next, while `loading`. */
  readonly page: OrdinalRange | null;
  /**
   * The rows between the edge and the stretch's nearest drawn row, which draw
   * nothing: kept loaded while the edge is in view, or the edge would fall
   * back as they were dropped and load them again.
   */
  readonly hiddenRun: OrdinalRange | null;
  /**
   * The drawn row nearest the edge, which an allowance is given against:
   * a new row drawn there starts the count again.
   */
  readonly drawnBoundary: number | null;
}

/**
 * Bytes of hidden rows the reader let an edge load beyond
 * {@link READY_EDGE_HIDDEN_SCAN_BYTES}, granted while `at` was its
 * `drawnBoundary`: a row drawn nearer the edge ends the grant.
 */
export interface ReadyEdgeGrant {
  readonly at: number | null;
  readonly bytes: number;
}

export interface ReadyEdgeAllowance {
  readonly above: ReadyEdgeGrant;
  readonly below: ReadyEdgeGrant;
}

export const NO_READY_EDGE_ALLOWANCE: ReadyEdgeAllowance = {
  above: { at: null, bytes: 0 },
  below: { at: null, bytes: 0 },
};

/** The two edges of the shown stretch. */
export interface ReadyStretchEdges {
  readonly above: ReadyStretchEdge;
  readonly below: ReadyStretchEdge;
}

const NO_EDGE: ReadyStretchEdge = {
  state: "none",
  page: null,
  hiddenRun: null,
  drawnBoundary: null,
};

/**
 * The shown stretch's edges: what loads past each, and whether its hidden
 * rows have run past the reader's allowance.
 *
 * A page is the undecided rows next to the edge, as many as one range answer
 * holds by the index's sizes and at least one. The store answers a range from
 * its first row on, so a page sized to one answer arrives whole and joins the
 * stretch, where a wider one would arrive from its far end first.
 *
 * @param allowance What the reader has let each edge load beyond the bound.
 */
export function readyStretchEdges(
  window: TranscriptWindow,
  stretch: TranscriptReadyStretch,
  allowance: ReadyEdgeAllowance,
): ReadyStretchEdges {
  let firstDrawn: number | null = null;
  let lastDrawn: number | null = null;
  for (const row of stretch.rows) {
    if (row.kind !== "hydrated" || row.ordinal === null) continue;
    firstDrawn ??= row.ordinal;
    lastDrawn = row.ordinal;
  }
  const start = stretch.loadingAbove === null ? 0 : stretch.loadingAbove + 1;
  const end = stretch.loadingBelow ?? window.rowCount;
  const hiddenBytes = (from: number, to: number): number => {
    let bytes = 0;
    for (const ordinal of stretch.omittedOrdinals) {
      if (ordinal >= from && ordinal < to) {
        bytes += expectedRowBytes(window, ordinal);
      }
    }
    return bytes;
  };
  const edge = (
    loading: number | null,
    hiddenRun: OrdinalRange,
    drawnBoundary: number | null,
    granted: ReadyEdgeGrant,
    page: () => OrdinalRange,
  ): ReadyStretchEdge => {
    if (loading === null) return NO_EDGE;
    const run = hiddenRun.toOrdinal > hiddenRun.fromOrdinal ? hiddenRun : null;
    const extra = granted.at === drawnBoundary ? granted.bytes : 0;
    const paused =
      run !== null &&
      hiddenBytes(run.fromOrdinal, run.toOrdinal) >=
        READY_EDGE_HIDDEN_SCAN_BYTES + extra;
    return {
      state: paused ? "paused" : "loading",
      page: paused ? null : page(),
      hiddenRun: run,
      drawnBoundary,
    };
  };
  const budget = TRANSCRIPT_RANGE_MAX_BYTES;
  return {
    above: edge(
      stretch.loadingAbove,
      { fromOrdinal: start, toOrdinal: firstDrawn ?? end },
      firstDrawn,
      allowance.above,
      () => {
        const last = stretch.loadingAbove ?? 0;
        let from = last;
        let bytes = expectedRowBytes(window, last);
        while (
          from > 0 &&
          bytes + expectedRowBytes(window, from - 1) <= budget
        ) {
          from -= 1;
          bytes += expectedRowBytes(window, from);
        }
        return { fromOrdinal: from, toOrdinal: last + 1 };
      },
    ),
    below: edge(
      stretch.loadingBelow,
      {
        fromOrdinal: lastDrawn === null ? start : lastDrawn + 1,
        toOrdinal: end,
      },
      lastDrawn,
      allowance.below,
      () => {
        const first = stretch.loadingBelow ?? window.rowCount;
        let to = first + 1;
        let bytes = expectedRowBytes(window, first);
        while (
          to < window.rowCount &&
          bytes + expectedRowBytes(window, to) <= budget
        ) {
          bytes += expectedRowBytes(window, to);
          to += 1;
        }
        return { fromOrdinal: first, toOrdinal: to };
      },
    ),
  };
}

/**
 * What the store is asked to hold loaded for the bots view: the rows the list
 * shows, and at an edge the reader is at, the hidden rows up to it and the
 * page past it. One range, since every part of it touches the next.
 *
 * @param visible The ordinals the list's rendered rows cover.
 * @param atTop Whether the list's rendered rows reach the stretch's first.
 * @param atBottom Whether they reach its last.
 */
export function readyStretchDemand(input: {
  readonly edges: ReadyStretchEdges;
  readonly visible: OrdinalRange | null;
  readonly atTop: boolean;
  readonly atBottom: boolean;
}): OrdinalRange | null {
  const { edges, visible, atTop, atBottom } = input;
  const parts: OrdinalRange[] = visible === null ? [] : [visible];
  const add = (edge: ReadyStretchEdge): void => {
    if (edge.hiddenRun !== null) parts.push(edge.hiddenRun);
    if (edge.page !== null) parts.push(edge.page);
  };
  if (atTop) add(edges.above);
  if (atBottom) add(edges.below);
  if (parts.length === 0) return null;
  return {
    fromOrdinal: Math.min(...parts.map((part) => part.fromOrdinal)),
    toOrdinal: Math.max(...parts.map((part) => part.toOrdinal)),
  };
}
