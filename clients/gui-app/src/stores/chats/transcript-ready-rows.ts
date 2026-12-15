import {
  TRANSCRIPT_RANGE_ENVELOPE_RESERVE_BYTES,
  TRANSCRIPT_RANGE_MAX_BYTES,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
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
 * A row whose loaded body drew nothing is REMEMBERED as hidden, by its index
 * entry, for as long as the index describes it the same way (row id and body
 * digest): dropping its body later does not make it undecided again, so
 * nothing drawn ever depends on a hidden row staying loaded. A row whose
 * drawing depends on other rows is not remembered
 * ({@link TranscriptReadyView.hidesByOwnBody}).
 *
 * One exception, the live edge: an undecided row among the transcript's last
 * {@link EAGER_TAIL_ROW_COUNT} does not end the stretch. A new message or a
 * streaming reply below it must not wait for it. It is PENDING: asked for
 * while the reader is near the end, and drawn in its place once it loads.
 *
 * A fold's classic part (the old conversation of an old chat) is drawn like
 * the full transcript; no stretch reaches past it.
 */
export interface TranscriptReadyStretch {
  /** What the list draws, in transcript order. */
  readonly rows: readonly TranscriptListRow[];
  /** The undecided row right above the stretch; `null` at its floor. */
  readonly loadingAbove: number | null;
  /** The undecided row right below the stretch; `null` when it reaches the end. */
  readonly loadingBelow: number | null;
  /**
   * Ordinals inside the stretch left out because their body, loaded now or
   * remembered, drew nothing, ascending: what reaching past an edge has cost.
   * Rows the index alone hides, or the host cannot serve, are not among them.
   */
  readonly scannedOrdinals: readonly number[];
  /** Undecided rows of the live edge inside the stretch, ascending. */
  readonly pendingOrdinals: readonly number[];
}

export interface TranscriptReadyRows {
  /** In transcript order; the last is the end's, even when it draws nothing. */
  readonly stretches: readonly TranscriptReadyStretch[];
  /** Every undecided row, those that cut and those pending, ascending. */
  readonly undecidedOrdinals: readonly number[];
  /** The first ordinal a stretch reaches: a fold's classic end, else 0. */
  readonly floorOrdinal: number;
  /**
   * Every remembered row whose body drew nothing, by ordinal, with its index
   * entry: what the next build is given. The same map as the build was given
   * when nothing in it changed.
   */
  readonly hiddenByBody: ReadonlyMap<number, RowSkeletonEntry>;
}

/** Whether `entry` describes the row and body `remembered` was decided on. */
function sameRowAndBody(
  remembered: RowSkeletonEntry,
  entry: RowSkeletonEntry,
): boolean {
  return (
    remembered === entry ||
    (remembered.rowId === entry.rowId &&
      remembered.bodyDigest === entry.bodyDigest)
  );
}

/** What the bots view decides about a row before its body loads. */
export interface TranscriptReadyView {
  /** Rows whose loaded body the view does not draw. */
  readonly withheldRowIds: ReadonlySet<string>;
  /** Rows whose index entry alone shows that the view draws nothing. */
  readonly hidesIndexedRow: (entry: RowSkeletonEntry) => boolean;
  /**
   * Whether the body loaded for the row at `ordinal` is the one its current
   * index entry describes. An older or carried body decides nothing: the row
   * stays undecided and loads again.
   */
  readonly hasFreshBody: (ordinal: number, rowId: string) => boolean;
  /**
   * Whether the view leaves the row out for what its own body says, never
   * for another row, its turn, a greeting or a request. Only these decisions
   * are remembered.
   */
  readonly hidesByOwnBody: (rowId: string) => boolean;
}

/**
 * `undecided`, or why the view leaves a row out: `known` when the current
 * index or host settles it, `loaded` when its fresh body drew nothing, and
 * `remembered` when such a body did against the same entry before.
 */
type Decision = "undecided" | "known" | "loaded" | "remembered";

interface RowEvidence {
  readonly ordinal: number;
  /** The row's id, `null` when nothing names it yet. */
  readonly rowId: string | null;
  /** Its current index entry; `null` for a carried or missing one. */
  readonly entry: RowSkeletonEntry | null;
  /**
   * The entry the list describes it by: the current one, or during a void
   * the voided index's, which still names the body a decision was made on.
   */
  readonly described: RowSkeletonEntry | null;
  /** Whether the host declared the row unavailable. */
  readonly unavailable: boolean;
  /** Whether a body for it is loaded and the view drew nothing from it. */
  readonly loadedUndrawn: boolean;
}

function decide(
  row: RowEvidence,
  view: TranscriptReadyView,
  remembered: ReadonlyMap<number, RowSkeletonEntry>,
): Decision {
  const { ordinal, rowId, entry } = row;
  if (entry !== null && (row.unavailable || view.hidesIndexedRow(entry)))
    return "known";
  if (row.loadedUndrawn && rowId !== null && view.hasFreshBody(ordinal, rowId))
    return "loaded";
  const { described } = row;
  const known = described === null ? undefined : remembered.get(ordinal);
  return known !== undefined &&
    described !== null &&
    sameRowAndBody(known, described)
    ? "remembered"
    : "undecided";
}

function evidenceOf(
  row: TranscriptListRow,
  ordinal: number,
  view: TranscriptReadyView,
): RowEvidence | null {
  if (row.kind !== "placeholder") return null;
  const indexed = row.provenance === "index" ? row.entry : null;
  return {
    ordinal,
    rowId: row.entry === null ? null : row.key,
    entry: indexed,
    described: row.entry,
    unavailable: row.unavailable === true,
    loadedUndrawn: view.withheldRowIds.has(row.key),
  };
}

/** Builds stretches over the rows in order. */
class StretchBuilder {
  readonly stretches: TranscriptReadyStretch[] = [];
  readonly undecidedOrdinals: number[] = [];
  private drawn: TranscriptListRow[] = [];
  private scanned: number[] = [];
  private pending: number[] = [];
  private loadingAbove: number | null = null;
  // Rows to remember with the entry their decision holds against, ascending;
  // a map is built only when they differ from what was remembered, so a
  // streamed update allocates none.
  private readonly remember: [number, RowSkeletonEntry][] = [];
  private changed = false;

  constructor(
    private readonly skeleton: readonly (RowSkeletonEntry | undefined)[],
    private readonly view: TranscriptReadyView,
    private readonly remembered: ReadonlyMap<number, RowSkeletonEntry>,
    private readonly liveEdgeFrom: number,
  ) {}

  draw(row: TranscriptListRow): void {
    this.drawn.push(row);
  }

  settle(row: RowEvidence): void {
    const decision = decide(row, this.view, this.remembered);
    if (decision === "undecided") this.undecided(row.ordinal);
    else if (decision !== "known") this.scan(row, decision === "remembered");
  }

  /** An ordinal the rows skip: the index or a dropped body leaves it out. */
  skipped(ordinal: number): void {
    const entry = this.skeleton[ordinal] ?? null;
    // A person's reaction the rows leave out is a mark on another message.
    if (entry?.personReaction === true) return;
    this.settle({
      ordinal,
      rowId: entry?.rowId ?? null,
      entry,
      described: entry,
      unavailable: false,
      loadedUndrawn: true,
    });
  }

  /** A row whose body drew nothing: kept when that body alone decides. */
  private scan(row: RowEvidence, remembered: boolean): void {
    this.scanned.push(row.ordinal);
    const kept = this.remembered.get(row.ordinal);
    if (remembered && kept !== undefined) {
      this.remember.push([row.ordinal, kept]);
      return;
    }
    const { entry, rowId } = row;
    if (entry === null || rowId === null || !this.view.hidesByOwnBody(rowId))
      return;
    this.remember.push([row.ordinal, entry]);
    if (kept !== entry) this.changed = true;
  }

  private undecided(ordinal: number): void {
    this.undecidedOrdinals.push(ordinal);
    if (ordinal >= this.liveEdgeFrom) {
      this.pending.push(ordinal);
      return;
    }
    // A run between two cuts that draws nothing is no stretch: its buffers
    // are cleared in place, so a long cold list costs no allocation per row.
    if (this.drawn.length > 0) {
      this.close(ordinal);
    } else {
      this.scanned.length = 0;
    }
    this.loadingAbove = ordinal;
  }

  close(loadingBelow: number | null): void {
    this.stretches.push({
      rows: this.drawn,
      loadingAbove: this.loadingAbove,
      loadingBelow,
      scannedOrdinals: this.scanned,
      pendingOrdinals: this.pending,
    });
    this.drawn = [];
    this.scanned = [];
    this.pending = [];
  }

  hiddenByBody(): ReadonlyMap<number, RowSkeletonEntry> {
    if (!this.changed && this.remember.length === this.remembered.size)
      return this.remembered;
    return new Map(this.remember);
  }
}

/**
 * The transcript's stretches.
 *
 * @param rows What `transcriptListRows` built for the chat.
 */
export function transcriptReadyStretches(input: {
  readonly rows: readonly TranscriptListRow[];
  readonly view: TranscriptReadyView;
  readonly rowCount: number;
  /** The current index, which settles a row the rows skip. */
  readonly skeleton: readonly (RowSkeletonEntry | undefined)[];
  /** The previous build's {@link TranscriptReadyRows.hiddenByBody}. */
  readonly remembered: ReadonlyMap<number, RowSkeletonEntry>;
}): TranscriptReadyRows {
  const { rows, view, rowCount, skeleton, remembered } = input;
  const floorOrdinal = rows[0]?.kind === "fold" ? rows[0].ordinalEnd : 0;
  const build = new StretchBuilder(
    skeleton,
    view,
    remembered,
    Math.max(0, rowCount - EAGER_TAIL_ROW_COUNT),
  );
  // The lowest ordinal no row has spoken for yet.
  let next = floorOrdinal;
  for (const row of rows) {
    if (row.ordinal === null || row.ordinal < floorOrdinal) {
      build.draw(row);
      continue;
    }
    const { ordinal } = row;
    for (let skipped = next; skipped < ordinal; skipped += 1)
      build.skipped(skipped);
    next = Math.max(next, ordinal + 1);
    const evidence = evidenceOf(row, ordinal, view);
    if (evidence === null) build.draw(row);
    else build.settle(evidence);
  }
  for (let skipped = next; skipped < rowCount; skipped += 1)
    build.skipped(skipped);
  build.close(null);
  return {
    stretches: build.stretches,
    undecidedOrdinals: build.undecidedOrdinals,
    floorOrdinal,
    hiddenByBody: build.hiddenByBody(),
  };
}

function includesSorted(sorted: readonly number[], value: number): boolean {
  let low = 0;
  let high = sorted.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (sorted[middle] === value) return true;
    if (sorted[middle] < value) low = middle + 1;
    else high = middle - 1;
  }
  return false;
}

/** The row the bots view's list is placed by. */
export interface TranscriptReadyAnchor {
  /** The row the reader is on, or that a jump or a restore lands on. */
  readonly rowId: string;
  /**
   * While the row is still undecided, show nothing but loading rather than
   * another stretch: a restore opens where the reader left, without passing
   * the end first.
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

/** The stretch nearest `ordinal`; on a tie, the earlier one. */
function nearestStretch(
  stretches: readonly TranscriptReadyStretch[],
  ordinal: number,
): TranscriptReadyStretch {
  let nearest = stretches[stretches.length - 1];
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
  return nearest;
}

/**
 * The stretch the list shows: the one drawing the anchor, the end's when there
 * is none. An undecided anchor is waited for when it asks; a row that can
 * never be drawn (hidden, unavailable) is stood in for by the stretch around
 * its place or, when none holds it, the nearest one.
 *
 * @param anchor With its place, `null` when the index does not name it, and
 * whether the index names every row yet.
 */
export function pickTranscriptReadyStretch(
  ready: TranscriptReadyRows,
  anchor:
    | (TranscriptReadyAnchor & {
        readonly ordinal: number | null;
        readonly indexComplete: boolean;
      })
    | null,
): TranscriptReadyPick {
  const { stretches } = ready;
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
  if (anchor.waitWhileCold && includesSorted(ready.undecidedOrdinals, ordinal))
    return { kind: "waiting", ordinal };
  const around = stretches.find(
    (stretch) =>
      (stretch.loadingAbove === null || ordinal > stretch.loadingAbove) &&
      (stretch.loadingBelow === null || ordinal < stretch.loadingBelow),
  );
  return {
    kind: "stretch",
    stretch: around ?? nearestStretch(stretches, ordinal),
  };
}

/**
 * How much loading past an edge may cost by itself: after this many bytes of
 * loaded rows that drew nothing, the edge waits for the reader to ask for
 * more. One chat's budget, so an edge never holds more than that of hidden
 * work loaded on its own.
 */
export const READY_EDGE_HIDDEN_SCAN_BYTES = TRANSCRIPT_WINDOW_MAX_BYTES;

/**
 * What one range answer holds for the rows: the store asks with the full
 * range budget, and the host keeps its envelope's share back from it.
 */
const READY_PAGE_BYTES =
  TRANSCRIPT_RANGE_MAX_BYTES - TRANSCRIPT_RANGE_ENVELOPE_RESERVE_BYTES;

/** A row id's quotes and comma, and its record's separator, in an answer. */
const ROW_FRAME_BYTES = 4;

/**
 * A row's expected share of an answer: its records by the index, plus its id
 * and separators, which the answer carries too; for a row the index has not
 * described yet, a twentieth of an answer.
 */
function expectedRowBytes(window: TranscriptWindow, ordinal: number): number {
  const entry = window.skeleton[ordinal];
  if (entry === undefined)
    return Math.floor(READY_PAGE_BYTES / EAGER_TAIL_ROW_COUNT);
  return entry.byteLength + entry.rowId.length + ROW_FRAME_BYTES;
}

/** One edge of the shown stretch. */
export interface ReadyStretchEdge {
  /**
   * `loading`: undecided rows lie past it and load as the reader reaches it.
   * `paused`: rows that drew nothing have cost
   * {@link READY_EDGE_HIDDEN_SCAN_BYTES} beyond the reader's grant, and it
   * waits to be asked.
   */
  readonly state: "none" | "loading" | "paused";
  /**
   * The rows past it to load next while `loading`: from the undecided row
   * outward, an estimate of one range answer by the index's sizes, at least
   * that row.
   */
  readonly page: OrdinalRange | null;
  /** The drawn row nearest the edge, which a grant is tied to. */
  readonly drawnBoundary: number | null;
}

/**
 * Bytes the reader let an edge spend past the bound, granted while `at` was
 * its `drawnBoundary`: a row drawn nearer the edge ends the grant.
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
  /** The live edge's pending rows, to load while the reader is near the end. */
  readonly pending: OrdinalRange | null;
}

/** One range answer's worth of rows from `cut` toward `limit`, by the index. */
function pageFrom(
  window: TranscriptWindow,
  cut: number,
  limit: number,
): OrdinalRange {
  const step = limit < cut ? -1 : 1;
  let from = cut;
  let to = cut + 1;
  let bytes = expectedRowBytes(window, cut);
  for (;;) {
    const next = step < 0 ? from - 1 : to;
    if (step < 0 ? next < limit : next >= limit) break;
    const nextBytes = expectedRowBytes(window, next);
    if (bytes + nextBytes > READY_PAGE_BYTES) break;
    bytes += nextBytes;
    if (step < 0) from = next;
    else to = next + 1;
  }
  return { fromOrdinal: from, toOrdinal: to };
}

function readyEdge(
  window: TranscriptWindow,
  stretch: TranscriptReadyStretch,
  side: {
    readonly cut: number | null;
    /** The ordinals between the drawn boundary and the cut. */
    readonly between: OrdinalRange;
    readonly drawnBoundary: number | null;
    readonly granted: ReadyEdgeGrant;
    /** How far a page may reach: the floor above, the row count below. */
    readonly limit: number;
  },
): ReadyStretchEdge {
  const { cut, between, drawnBoundary, granted, limit } = side;
  if (cut === null) return { state: "none", page: null, drawnBoundary };
  let scannedBytes = 0;
  for (const ordinal of stretch.scannedOrdinals) {
    if (ordinal >= between.fromOrdinal && ordinal < between.toOrdinal)
      scannedBytes += expectedRowBytes(window, ordinal);
  }
  const extra = granted.at === drawnBoundary ? granted.bytes : 0;
  if (scannedBytes >= READY_EDGE_HIDDEN_SCAN_BYTES + extra) {
    return { state: "paused", page: null, drawnBoundary };
  }
  return {
    state: "loading",
    page: pageFrom(window, cut, limit),
    drawnBoundary,
  };
}

/**
 * The shown stretch's edges: what loads past each, what stays loaded while
 * the reader is there, and whether loading has paused.
 */
export function readyStretchEdges(
  window: TranscriptWindow,
  ready: TranscriptReadyRows,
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
  const start =
    stretch.loadingAbove === null
      ? ready.floorOrdinal
      : stretch.loadingAbove + 1;
  const end = stretch.loadingBelow ?? window.rowCount;
  const pending = stretch.pendingOrdinals;
  return {
    above: readyEdge(window, stretch, {
      cut: stretch.loadingAbove,
      between: { fromOrdinal: start, toOrdinal: firstDrawn ?? end },
      drawnBoundary: firstDrawn,
      granted: allowance.above,
      limit: ready.floorOrdinal,
    }),
    below: readyEdge(window, stretch, {
      cut: stretch.loadingBelow,
      between: {
        fromOrdinal: lastDrawn === null ? start : lastDrawn + 1,
        toOrdinal: end,
      },
      drawnBoundary: lastDrawn,
      granted: allowance.below,
      limit: window.rowCount,
    }),
    pending:
      pending.length === 0
        ? null
        : {
            fromOrdinal: pending[0],
            toOrdinal: pending[pending.length - 1] + 1,
          },
  };
}

/**
 * The one range the bots view asks the store for: the rows the list shows
 * and, at an edge the reader is at, the page of undecided rows past it; near
 * the end, the live edge's pending rows. Nothing is asked for only to keep a
 * hidden row loaded: its decision is remembered instead. The store fetches a
 * range's lowest missing rows first, so above the list the page comes before
 * any hidden row between it and the shown rows.
 *
 * @param visible The ordinals the list's rendered rows cover.
 * @param atTop Whether the rendered rows reach the stretch's first.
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
    if (edge.page !== null) parts.push(edge.page);
  }
  const { pending } = edges;
  if (
    pending !== null &&
    (atBottom || (visible !== null && visible.toOrdinal > pending.fromOrdinal))
  ) {
    parts.push(pending);
  }
  if (parts.length === 0) return null;
  return {
    fromOrdinal: Math.min(...parts.map((part) => part.fromOrdinal)),
    toOrdinal: Math.max(...parts.map((part) => part.toOrdinal)),
  };
}
