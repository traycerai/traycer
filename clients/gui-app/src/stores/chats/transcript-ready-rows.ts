import { TRANSCRIPT_RANGE_MAX_BYTES } from "@traycer/protocol/persistence/chat-transcript/read-range";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import {
  EAGER_TAIL_ROW_COUNT,
  type OrdinalRange,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import { TRANSCRIPT_WINDOW_MAX_BYTES } from "@/stores/replica-memory/budget-limits";

/**
 * # The bots view lists only rows it can draw
 *
 * Most rows of a bot's transcript are its own work, which the bots view does
 * not draw. Until a row's body loads, only its index entry speaks for it, and
 * the entry settles that for a few kinds of rows only. So the list never holds
 * a row it cannot draw yet. It holds one STRETCH of the transcript: a run of
 * rows each of which is loaded or known to draw nothing. Where a row is still
 * undecided the stretch ends, and the list shows its loading there, above or
 * below the rows, never between two messages.
 *
 * One exception, the live edge: undecided rows among the transcript's last
 * {@link EAGER_TAIL_ROW_COUNT}, which the store loads first, do not end the
 * stretch. A new message or a streaming reply below them must not wait for
 * them; one that turns out to draw appears in its place at the bottom.
 *
 * An old chat's classic part (above a fold) keeps its placeholders.
 */
export interface TranscriptReadyStretch {
  /** What the list draws, in transcript order. */
  readonly rows: readonly TranscriptListRow[];
  /** The undecided row right above the stretch; `null` at the start. */
  readonly loadingAbove: number | null;
  /** The undecided row right below the stretch; `null` when it reaches the end. */
  readonly loadingBelow: number | null;
  /**
   * Ordinals inside the stretch left out because they draw nothing, ascending.
   * Undecided rows of the live edge are not among them.
   */
  readonly omittedOrdinals: readonly number[];
}

/** What the bots view decides about a row before its body loads. */
export interface TranscriptReadyView {
  /** Rows whose loaded body the view does not draw. */
  readonly withheldRowIds: ReadonlySet<string>;
  /** Rows whose index entry alone shows that the view draws nothing. */
  readonly hidesIndexedRow: (entry: RowSkeletonEntry) => boolean;
}

/**
 * The transcript's stretches, in order. The last is the one at the end, and is
 * there even when it draws nothing yet.
 *
 * @param rows What `transcriptListRows` built for the chat.
 */
export function transcriptReadyStretches(input: {
  readonly rows: readonly TranscriptListRow[];
  readonly view: TranscriptReadyView;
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
  // draws nothing: a held body the renderer dropped, or a person's reaction.
  let next = classicEnd;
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
      row.unavailable === true ||
      view.withheldRowIds.has(row.key) ||
      (row.entry !== null && view.hidesIndexedRow(row.entry))
    ) {
      omitted.push(ordinal);
      continue;
    }
    if (ordinal >= liveEdgeFrom) continue;
    // A run between two undecided rows that draws nothing is no stretch.
    if (drawn.length > 0) {
      stretches.push({
        rows: drawn,
        loadingAbove,
        loadingBelow: ordinal,
        omittedOrdinals: omitted,
      });
    }
    drawn = [];
    omitted = [];
    loadingAbove = ordinal;
  }
  for (let skipped = next; skipped < rowCount; skipped += 1) {
    omitted.push(skipped);
  }
  stretches.push({
    rows: drawn,
    loadingAbove,
    loadingBelow: null,
    omittedOrdinals: omitted,
  });
  return stretches;
}

/** The row the bots view's list is placed by. */
export interface TranscriptReadyAnchor {
  /** The row the reader is on, or that a jump or a restore lands on. */
  readonly rowId: string;
  /**
   * While the index names the row and its body has not come, show nothing but
   * loading rather than another stretch: a restore opens where the reader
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
 * The stretch the list shows: the one holding the anchor, the end's when there
 * is none. A row that draws nothing belongs to the stretch around its ordinal.
 * A row the index names but no stretch holds is still loading: waited for when
 * the anchor asks, else stood in for by the nearest stretch.
 *
 * @param anchor With its place, `null` when the index does not name it, and
 * whether the index names every row yet.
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
    if (distance < nearestDistance) {
      nearest = stretch;
      nearestDistance = distance;
    }
  }
  return { kind: "stretch", stretch: nearest };
}

/**
 * How much of an edge's hidden rows loads by itself: after this many bytes of
 * rows that draw nothing, with nothing found to show, the edge waits for the
 * reader to ask for more. One chat's budget, so an edge never holds more than
 * that of hidden work loaded.
 */
export const READY_EDGE_HIDDEN_SCAN_BYTES = TRANSCRIPT_WINDOW_MAX_BYTES;

/**
 * A row's expected load size: the index's, or for a row the index has not
 * described yet, a share that lets twenty of them fill one range.
 */
function expectedRowBytes(window: TranscriptWindow, ordinal: number): number {
  return (
    window.skeleton[ordinal]?.byteLength ??
    Math.ceil(TRANSCRIPT_RANGE_MAX_BYTES / EAGER_TAIL_ROW_COUNT)
  );
}

/** One edge of the shown stretch. */
export interface ReadyStretchEdge {
  /**
   * `loading`: rows past it load as the reader reaches it. `paused`: it has
   * loaded {@link READY_EDGE_HIDDEN_SCAN_BYTES} of rows that draw nothing,
   * beyond the reader's grant, and waits to be asked.
   */
  readonly state: "none" | "loading" | "paused";
  /** The rows past it to load next, while `loading`. */
  readonly page: OrdinalRange | null;
  /**
   * The rows between the edge and the stretch's nearest drawn row, which draw
   * nothing: kept loaded while the edge is in view, or they would be dropped
   * and loaded again.
   */
  readonly hiddenRun: OrdinalRange | null;
  /** The drawn row nearest the edge, which a grant is tied to. */
  readonly drawnBoundary: number | null;
}

/**
 * Bytes of hidden rows the reader let an edge load past the bound, granted
 * while `at` was its `drawnBoundary`: a row drawn nearer the edge ends it.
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
 * The shown stretch's edges: what loads past each, and whether its hidden rows
 * have run past the reader's allowance.
 *
 * A page is the undecided rows next to the edge, as many as one range answer
 * holds by the index's sizes, at least one. The host answers a range from its
 * first row on, so a page of one answer arrives whole and joins the stretch.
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
  const edge = (side: {
    readonly loading: number | null;
    readonly hiddenRun: OrdinalRange;
    readonly drawnBoundary: number | null;
    readonly granted: ReadyEdgeGrant;
    readonly step: -1 | 1;
  }): ReadyStretchEdge => {
    const { loading, hiddenRun, drawnBoundary, granted, step } = side;
    if (loading === null) return NO_EDGE;
    const run = hiddenRun.toOrdinal > hiddenRun.fromOrdinal ? hiddenRun : null;
    let hiddenBytes = 0;
    for (const ordinal of stretch.omittedOrdinals) {
      if (run !== null && ordinal >= run.fromOrdinal && ordinal < run.toOrdinal)
        hiddenBytes += expectedRowBytes(window, ordinal);
    }
    const extra = granted.at === drawnBoundary ? granted.bytes : 0;
    if (run !== null && hiddenBytes >= READY_EDGE_HIDDEN_SCAN_BYTES + extra) {
      return { state: "paused", page: null, hiddenRun: run, drawnBoundary };
    }
    let from = loading;
    let to = loading + 1;
    let bytes = expectedRowBytes(window, loading);
    for (;;) {
      const nextOrdinal = step < 0 ? from - 1 : to;
      if (nextOrdinal < 0 || nextOrdinal >= window.rowCount) break;
      const nextBytes = expectedRowBytes(window, nextOrdinal);
      if (bytes + nextBytes > TRANSCRIPT_RANGE_MAX_BYTES) break;
      bytes += nextBytes;
      if (step < 0) from = nextOrdinal;
      else to = nextOrdinal + 1;
    }
    return {
      state: "loading",
      page: { fromOrdinal: from, toOrdinal: to },
      hiddenRun: run,
      drawnBoundary,
    };
  };
  return {
    above: edge({
      loading: stretch.loadingAbove,
      hiddenRun: { fromOrdinal: start, toOrdinal: firstDrawn ?? end },
      drawnBoundary: firstDrawn,
      granted: allowance.above,
      step: -1,
    }),
    below: edge({
      loading: stretch.loadingBelow,
      hiddenRun: {
        fromOrdinal: lastDrawn === null ? start : lastDrawn + 1,
        toOrdinal: end,
      },
      drawnBoundary: lastDrawn,
      granted: allowance.below,
      step: 1,
    }),
  };
}

/**
 * The one range the bots view asks the store to hold loaded: the rows the list
 * shows and, at an edge the reader is at, the hidden rows up to it and the page
 * past it. Every part touches the next.
 *
 * @param visible The ordinals the list's rendered rows cover.
 * @param atTop Whether the rendered rows reach the stretch's first row.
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
  const reached: ReadyStretchEdge[] = [];
  if (atTop) reached.push(edges.above);
  if (atBottom) reached.push(edges.below);
  for (const edge of reached) {
    if (edge.hiddenRun !== null) parts.push(edge.hiddenRun);
    if (edge.page !== null) parts.push(edge.page);
  }
  if (parts.length === 0) return null;
  return {
    fromOrdinal: Math.min(...parts.map((part) => part.fromOrdinal)),
    toOrdinal: Math.max(...parts.map((part) => part.toOrdinal)),
  };
}
