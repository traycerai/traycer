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
interface PairSpan {
  /** `null` once the pair's first message is in. */
  readonly from: StretchPlace | null;
  readonly to: StretchPlace;
  /** Oldest first. */
  readonly rows: ReadonlyArray<StretchRow>;
}

export interface CommGraphPairRead {
  readonly before: StretchPlace;
  readonly into: "ahead" | "span";
}

export interface CommGraphPairHistory {
  /** Where the graph's part begins. */
  readonly edge: StretchPlace;
  readonly span: PairSpan;
  /** What comes after `span`, being read down to where that ends. */
  readonly ahead: PairSpan | null;
  /** The page to read now, the same object for as long as it is asked for. */
  readonly reading: CommGraphPairRead | null;
  /**
   * What arrived since `reading` was asked for and stands where its page can
   * reach. The page can be from before that.
   */
  readonly arrivals: ReadonlyArray<StretchRow>;
  /** The reader wants what comes before `span`. */
  readonly isOlderAsked: boolean;
  /** How many pages in a row had nothing to show. */
  readonly silentPages: number;
  readonly failure: "failed" | "none" | "retrying";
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
  const to = readAheadEnd(own, edge);
  return withNextRead({
    edge,
    span: { from: to, to, rows: [] },
    ahead: null,
    reading: null,
    arrivals: [],
    isOlderAsked: true,
    silentPages: 0,
    failure: "none",
    isDeleted,
  });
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
    return history.isOlderAsked ? openCommGraphPairHistory(graph) : null;
  }
  let next = withDeletion(history, isDeleted);
  if (compareStretchPlaces(edge, next.edge) !== 0) next = { ...next, edge };
  if (
    next.ahead === null &&
    compareStretchPlaces(end, to) > 0 &&
    countRowsTo(own.rows, to, false) <= READ_AHEAD_ROWS / 2
  ) {
    next = { ...next, ahead: { from: end, to: end, rows: [] } };
  }
  return withNextRead(next);
}

/** The answer to `read`, unless something else is asked for by now. */
export function withCommGraphPairPage(
  history: CommGraphPairHistory,
  read: CommGraphPairRead,
  page: CommGraphPairPage,
): CommGraphPairHistory {
  const { ahead, arrivals, edge, reading, span } = history;
  if (reading !== read) return history;
  const { next } = page;
  const rows = withCommGraphPairRows(
    page.rows,
    arrivals.filter(
      (row) =>
        next === null ||
        compareStretchPlaces(placeOfStretchRow(row), next) >= 0,
    ),
  );
  const landed: CommGraphPairHistory = {
    ...history,
    arrivals: [],
    failure: "none",
  };
  if (read.into === "span" || ahead === null) {
    const silentPages =
      countRowsTo(rows, edge, false) === 0 ? history.silentPages + 1 : 0;
    return withNextRead({
      ...landed,
      span: { ...span, from: next, rows: [...rows, ...span.rows] },
      silentPages,
      isOlderAsked:
        next !== null && silentPages > 0 && silentPages < SILENT_PAGES,
    });
  }
  const piece = { ...ahead, from: next, rows: [...rows, ...ahead.rows] };
  if (next !== null && compareStretchPlaces(next, span.to) > 0) {
    return withNextRead({ ...landed, ahead: piece });
  }
  const added = piece.rows.slice(countRowsTo(piece.rows, span.to, false));
  return withNextRead({
    ...landed,
    ahead: null,
    span: { from: span.from, to: piece.to, rows: [...span.rows, ...added] },
  });
}

/** `read` brought nothing. It is asked for again only when told to. */
export function withCommGraphPairFailure(
  history: CommGraphPairHistory,
  read: CommGraphPairRead,
): CommGraphPairHistory {
  if (history.reading !== read) return history;
  return withNextRead({ ...history, failure: "failed" });
}

/** The reader asks for more, or for what failed to be read again. */
export function withCommGraphPairAsked(
  history: CommGraphPairHistory,
): CommGraphPairHistory {
  return withNextRead(
    history.failure === "failed"
      ? { ...history, failure: "retrying" }
      : { ...history, isOlderAsked: true, silentPages: 0 },
  );
}

/** Whether so many pages had nothing to show that the reader is to ask again. */
export function isCommGraphPairHistoryPaused(
  history: CommGraphPairHistory,
): boolean {
  return history.silentPages >= SILENT_PAGES;
}

/**
 * Messages of the pair that a live feed has brought, in any order. One counts
 * only where these were read, or are being read. The graph takes in those after
 * them, and those before come with their page.
 */
export function withCommGraphPairArrivals(
  history: CommGraphPairHistory,
  rows: ReadonlyArray<StretchRow>,
): CommGraphPairHistory {
  const { ahead, reading, span } = history;
  const nextSpan = withArrivalsIn(span, rows);
  const nextAhead = ahead === null ? null : withArrivalsIn(ahead, rows);
  const awaited =
    reading === null
      ? []
      : rows.filter(
          (row) =>
            compareStretchPlaces(placeOfStretchRow(row), reading.before) < 0,
        );
  if (nextSpan === span && nextAhead === ahead && awaited.length === 0) {
    return history;
  }
  return {
    ...history,
    span: nextSpan,
    ahead: nextAhead,
    arrivals: [...history.arrivals, ...awaited],
  };
}

/**
 * Lets go of all but the newest `kept` of the messages the panel draws from
 * here. A later page can bring the others again.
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
    span: { ...span, from: placeOfStretchRow(rows[0]), rows },
    isOlderAsked: false,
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
  return isSame ? history : { ...history, reading: next, arrivals: [] };
}

function nextRead(history: CommGraphPairHistory): CommGraphPairRead | null {
  const { ahead, failure, isOlderAsked, span } = history;
  if (failure === "failed") return null;
  const older: CommGraphPairRead | null =
    isOlderAsked && span.from !== null
      ? { before: span.from, into: "span" }
      : null;
  const newer: CommGraphPairRead | null =
    ahead === null || ahead.from === null
      ? null
      : { before: ahead.from, into: "ahead" };
  return isCommGraphPairHistoryWhole(history)
    ? (older ?? newer)
    : (newer ?? older);
}

function withDeletion(
  history: CommGraphPairHistory,
  isDeleted: CommGraphPairGraph["isDeleted"],
): CommGraphPairHistory {
  if (isDeleted === history.isDeleted) return history;
  const kept = (rows: ReadonlyArray<StretchRow>) =>
    rows.some(isDeleted) ? rows.filter((row) => !isDeleted(row)) : rows;
  const { ahead, arrivals, span } = history;
  return {
    ...history,
    span: { ...span, rows: kept(span.rows) },
    ahead: ahead === null ? null : { ...ahead, rows: kept(ahead.rows) },
    arrivals: kept(arrivals),
    isDeleted,
  };
}

function withArrivalsIn(
  span: PairSpan,
  arrivals: ReadonlyArray<StretchRow>,
): PairSpan {
  const { from, to } = span;
  const rows = withCommGraphPairRows(
    span.rows,
    arrivals.filter((row) => {
      const place = placeOfStretchRow(row);
      return (
        compareStretchPlaces(place, to) < 0 &&
        (from === null || compareStretchPlaces(place, from) >= 0)
      );
    }),
  );
  return rows === span.rows ? span : { ...span, rows };
}
