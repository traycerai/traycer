/**
 * The messages of one pair that its panel holds for itself, for a reader who
 * goes further back than the graph does. It is an immutable value and the
 * functions that make the next one. It says which page to read next and reads
 * nothing itself.
 *
 * The panel draws the graph's rows from the graph's older edge on, and these
 * strictly before it. No row goes from one part to the other. These reach some
 * way past the edge, so that the two still meet while it moves on, as it does
 * with every message once the graph holds all it can.
 */
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  COMM_GRAPH_PAIR_PAGE_ROWS,
  withCommGraphPairRows,
  type CommGraphPairPage,
} from "@/lib/comm-graph/comm-graph-pair-reader";
import { COMM_GRAPH_PICTURE_BEHIND } from "@/lib/comm-graph/comm-graph-picture";
import { countRowsTo, type HeldRange } from "@/lib/comm-graph/held-feed-merge";
import {
  compareStretchPlaces,
  placeOfStretchRow,
  STRETCH_PAGE_ROWS,
  type StretchPlace,
  type StretchRow,
} from "@/lib/comm-graph/held-stretch";

/**
 * How far past the graph's edge the panel reads, in the graph's messages. One
 * page reaches that far even where every one of them is the pair's.
 */
const READ_AHEAD_ROWS = COMM_GRAPH_PAIR_PAGE_ROWS;

/**
 * How many pages with nothing to show are read before the reader is asked
 * again: as many pages of the feed as the graph's own picture takes.
 */
const SILENT_PAGES = Math.ceil(
  (COMM_GRAPH_PICTURE_BEHIND + 1) / STRETCH_PAGE_ROWS,
);

/** What the graph holds, and which messages are deleted by now. */
export interface CommGraphPairGraph {
  readonly own: HeldRange;
  /** Another function each time more is deleted. */
  readonly isDeleted: (row: CommGraphEvent) => boolean;
}

/** Messages read without a gap: from `from` on, up to but without `to`. */
interface PairRange {
  /** `null` once the pair's first message is in. */
  readonly from: StretchPlace | null;
  readonly to: StretchPlace;
  /** Oldest first. */
  readonly rows: ReadonlyArray<StretchRow>;
}

/** A range that pages are added to, each before the ones it has. */
interface PairSpan extends PairRange {
  /** Whether what comes before `from` is to be read. */
  readonly isAsked: boolean;
  /** How many pages in a row had nothing to show. */
  readonly silentPages: number;
  /** The page before `from` could not be read. It stays until one is. */
  readonly hasFailed: boolean;
}

export interface CommGraphPairRead {
  readonly before: StretchPlace;
  readonly into: "ahead" | "span";
}

export interface CommGraphPairHistory {
  /** Where the graph's part begins. */
  readonly edge: StretchPlace;
  /** Its earlier pages are read as the reader asks for them. */
  readonly span: PairSpan;
  /**
   * What comes after `span`, being read down to where that ends. With nothing to
   * read it is empty and stands there.
   */
  readonly ahead: PairSpan;
  /** The page to read now, the same object for as long as it is asked for. */
  readonly reading: CommGraphPairRead | null;
  readonly isDeleted: CommGraphPairGraph["isDeleted"];
}

/** Whether messages exist from before the ones the graph holds. */
export function hasCommGraphPairOlder(own: HeldRange): boolean {
  return edgeOf(own) !== null;
}

/** Asks for the first page; `null` where the graph holds the first message. */
export function openCommGraphPairHistory(
  graph: CommGraphPairGraph,
): CommGraphPairHistory | null {
  const { isDeleted, own } = graph;
  const edge = edgeOf(own);
  if (edge === null) return null;
  const span = spanUpTo(readAheadEnd(own, edge));
  return withNextRead({ edge, span, ahead: span, reading: null, isDeleted });
}

/**
 * `history` for what the graph holds now, or `null` once what was read is of no
 * more use: the graph holds the first message, or it went back beyond all of it.
 */
export function followCommGraphPairHistory(
  history: CommGraphPairHistory,
  graph: CommGraphPairGraph,
): CommGraphPairHistory | null {
  const { isDeleted, own } = graph;
  const edge = edgeOf(own);
  if (edge === null) return null;
  const { from, to } = history.span;
  const end = readAheadEnd(own, edge);
  if (from !== null && compareStretchPlaces(end, from) < 0) {
    return history.span.isAsked ? openCommGraphPairHistory(graph) : null;
  }
  let next = withDeletion(history, isDeleted);
  if (compareStretchPlaces(edge, next.edge) !== 0) next = { ...next, edge };
  if (
    !isMissingAhead(next) &&
    compareStretchPlaces(end, to) > 0 &&
    countRowsTo(own.rows, to, false) <= READ_AHEAD_ROWS / 2
  ) {
    next = { ...next, ahead: { ...next.ahead, from: end, to: end } };
  }
  return withNextRead(next);
}

/**
 * The answer to `read`, unless something else is asked for by now. The page can
 * be from before `arrivals`, what a live feed brought while it was on its way.
 */
export function withCommGraphPairPage(
  history: CommGraphPairHistory,
  read: CommGraphPairRead,
  page: CommGraphPairPage,
  arrivals: ReadonlyArray<StretchRow>,
): CommGraphPairHistory {
  const { ahead, edge, isDeleted, reading, span } = history;
  if (reading !== read) return history;
  const { next } = page;
  const range = { from: next, to: read.before, rows: page.rows };
  // More can be deleted by now than when the page was read.
  const rows = withArrivals(range, arrivals).rows.filter(
    (row) => !isDeleted(row),
  );
  const shown = countRowsTo(rows, edge, false);
  // A page on the way down to `span` can reach into it, and bring that again.
  const held = read.into === "ahead" ? countRowsTo(rows, span.to, false) : 0;
  const withPage = (piece: PairSpan): PairSpan => {
    const silentPages = shown <= held ? piece.silentPages + 1 : 0;
    return {
      ...piece,
      from: next,
      rows: [...rows, ...piece.rows],
      isAsked: silentPages < SILENT_PAGES,
      silentPages,
      hasFailed: false,
    };
  };
  if (read.into === "span") {
    const older = withPage(span);
    // One page with something to show is as much as the reader asked for.
    const isAsked = older.isAsked && older.silentPages > 0 && next !== null;
    return withNextRead({ ...history, span: { ...older, isAsked } });
  }
  const piece = withPage(ahead);
  if (next !== null && compareStretchPlaces(next, span.to) > 0) {
    return withNextRead({ ...history, ahead: piece });
  }
  const { to } = piece;
  const added = piece.rows.slice(countRowsTo(piece.rows, span.to, false));
  // The graph can have gone further by now. As long as it is beyond what was
  // read, the silent pages go on counting.
  const isWhole = compareStretchPlaces(edge, to) <= 0;
  return withNextRead({
    ...history,
    ahead: isWhole ? spanUpTo(to) : { ...piece, from: to, rows: [] },
    span: {
      ...span,
      to,
      rows: [...span.rows, ...added],
      isAsked: span.isAsked && span.from !== null,
    },
  });
}

/** `read` brought nothing. It is asked for again only when told to. */
export function withCommGraphPairFailure(
  history: CommGraphPairHistory,
  read: CommGraphPairRead,
): CommGraphPairHistory {
  const { ahead, reading, span } = history;
  if (reading !== read) return history;
  const failed = { isAsked: false, hasFailed: true };
  return withNextRead(
    read.into === "span"
      ? { ...history, span: { ...span, ...failed } }
      : { ...history, ahead: { ...ahead, ...failed } },
  );
}

/** The reader asks for more, and for all that had stopped to go on. */
export function withCommGraphPairAsked(
  history: CommGraphPairHistory,
): CommGraphPairHistory {
  const { ahead, span } = history;
  const asked = { isAsked: true, silentPages: 0 };
  return withNextRead({
    ...history,
    span: { ...span, ...asked },
    ahead: { ...ahead, ...asked },
  });
}

/** How the reads stand, for the control that asks for more. */
export function commGraphPairReadState({
  ahead,
  reading,
  span,
}: CommGraphPairHistory): {
  readonly hasFailed: boolean;
  /** A page that the reader waits for is being read. */
  readonly isLoading: boolean;
  /** So many pages had nothing to show that the reader is to ask again. */
  readonly isPaused: boolean;
} {
  return {
    hasFailed: span.hasFailed || ahead.hasFailed,
    isLoading: reading !== null && span.isAsked,
    isPaused: [span, ahead].some(
      ({ from, silentPages }) => from !== null && silentPages >= SILENT_PAGES,
    ),
  };
}

/**
 * Messages of the pair that a live feed has brought, in any order. One counts
 * only where these were read. The graph takes in those after them, and those
 * before come with their page.
 */
export function withCommGraphPairArrivals(
  history: CommGraphPairHistory,
  rows: ReadonlyArray<StretchRow>,
): CommGraphPairHistory {
  const { ahead, span } = history;
  const nextSpan = withArrivals(span, rows);
  const nextAhead = withArrivals(ahead, rows);
  return nextSpan === span && nextAhead === ahead
    ? history
    : { ...history, span: nextSpan, ahead: nextAhead };
}

/**
 * Lets go of all but the newest `kept` of the messages the panel draws from
 * here, and of the read for what comes before them. A later page can bring the
 * others again.
 */
export function trimCommGraphPairHistory(
  history: CommGraphPairHistory,
  kept: number,
): CommGraphPairHistory | null {
  if (kept <= 0) return null;
  const { span } = history;
  const start = commGraphPairShownCount(history) - kept;
  if (start <= 0) return history;
  const rows = span.rows.slice(start);
  return withNextRead({
    ...history,
    span: {
      ...spanUpTo(span.to),
      from: placeOfStretchRow(rows[0]),
      rows,
      isAsked: false,
    },
  });
}

/** How many of the held messages are the panel's to draw. */
export function commGraphPairShownCount(history: CommGraphPairHistory): number {
  return countRowsTo(history.span.rows, history.edge, false);
}

/** Whether nothing is missing between what was read and the graph's part. */
export function isCommGraphPairHistoryWhole(
  history: CommGraphPairHistory,
): boolean {
  return compareStretchPlaces(history.edge, history.span.to) <= 0;
}

/** Nothing read yet, and the page before `to` to be. */
function spanUpTo(to: StretchPlace): PairSpan {
  return {
    from: to,
    to,
    rows: [],
    isAsked: true,
    silentPages: 0,
    hasFailed: false,
  };
}

/** Whether something between `ahead` and `span` is yet to be read. */
function isMissingAhead({ ahead, span }: CommGraphPairHistory): boolean {
  return ahead.from !== null && compareStretchPlaces(ahead.from, span.to) > 0;
}

function edgeOf({ older }: HeldRange): StretchPlace | null {
  return older.kind === "end" ? null : older.from;
}

/** Where a read that starts now is to begin: some way into the graph's part. */
function readAheadEnd(own: HeldRange, edge: StretchPlace): StretchPlace {
  const row = own.rows.at(Math.min(READ_AHEAD_ROWS, own.rows.length - 1));
  return row === undefined ? edge : placeOfStretchRow(row);
}

function withNextRead(history: CommGraphPairHistory): CommGraphPairHistory {
  const next = nextRead(history);
  const { reading } = history;
  const isSame =
    next === null || reading === null
      ? next === reading
      : next.into === reading.into &&
        compareStretchPlaces(next.before, reading.before) === 0;
  return isSame ? history : { ...history, reading: next };
}

/** Where the two parts do not meet, what is missing comes before all else. */
function nextRead(history: CommGraphPairHistory): CommGraphPairRead | null {
  const { ahead, span } = history;
  const isWhole = isCommGraphPairHistoryWhole(history);
  if (isWhole && span.isAsked && span.from !== null) {
    return { before: span.from, into: "span" };
  }
  return ahead.isAsked && ahead.from !== null && isMissingAhead(history)
    ? { before: ahead.from, into: "ahead" }
    : null;
}

function withDeletion(
  history: CommGraphPairHistory,
  isDeleted: CommGraphPairGraph["isDeleted"],
): CommGraphPairHistory {
  if (isDeleted === history.isDeleted) return history;
  const kept = (rows: ReadonlyArray<StretchRow>) =>
    rows.some(isDeleted) ? rows.filter((row) => !isDeleted(row)) : rows;
  const { ahead, span } = history;
  return {
    ...history,
    span: { ...span, rows: kept(span.rows) },
    ahead: { ...ahead, rows: kept(ahead.rows) },
    isDeleted,
  };
}

/** `range` with those of `arrivals` that stand in it. */
function withArrivals<Range extends PairRange>(
  range: Range,
  arrivals: ReadonlyArray<StretchRow>,
): Range {
  const { from, to } = range;
  const rows = withCommGraphPairRows(
    range.rows,
    arrivals.filter((row) => {
      const place = placeOfStretchRow(row);
      return (
        compareStretchPlaces(place, to) < 0 &&
        (from === null || compareStretchPlaces(place, from) >= 0)
      );
    }),
  );
  return rows === range.rows ? range : { ...range, rows };
}
