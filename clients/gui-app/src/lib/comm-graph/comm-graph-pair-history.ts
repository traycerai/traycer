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
  isReadBackTo,
  pairReachHolding,
  type PairReach,
} from "@/lib/comm-graph/comm-graph-pair-reach";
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
 * How many pages with nothing to show are read of one feed before the reader is
 * asked again: as many pages of the feed as the graph's own picture takes.
 */
const SILENT_PAGES = Math.ceil(
  (COMM_GRAPH_PICTURE_BEHIND + 1) / STRETCH_PAGE_ROWS,
);

/** What the graph holds, and which messages are deleted by now. */
export interface CommGraphPairGraph {
  readonly own: HeldRange;
  /**
   * The feeds the graph draws from: the team environments', `null` the person's.
   * Another list once they are others.
   */
  readonly feeds: ReadonlyArray<string | null>;
  /** Another function each time more is deleted. */
  readonly isDeleted: (row: CommGraphEvent) => boolean;
}

interface CountedReach extends PairReach {
  /** How many of the feed's pages in a row had nothing to show. */
  readonly silentPages: number;
}

/** By feed, how far back it was read. */
type PairReaches = ReadonlyMap<string | null, CountedReach>;

/** Messages read without a gap: from `from` on, up to but without `to`. */
interface PairSpan {
  /** `null` once the pair's first message is in. */
  readonly from: StretchPlace | null;
  readonly to: StretchPlace;
  /** Oldest first. */
  readonly rows: ReadonlyArray<StretchRow>;
  /** The one that has come the least far stands at `from`. */
  readonly reaches: PairReaches;
  /** What the others have brought from before `from`, oldest first. */
  readonly beyond: ReadonlyArray<StretchRow>;
  /** Whether what comes before `from` is to be read. */
  readonly isAsked: boolean;
  /** A page before `from` could not be read. It stays until one is. */
  readonly hasFailed: boolean;
}

export interface CommGraphPairRead {
  readonly before: StretchPlace;
  /** Those that stand there. A page of each is to be read. */
  readonly feeds: ReadonlyArray<string | null>;
  readonly into: "ahead" | "span";
}

/** By feed, the page that was read of it, `null` where none could be. */
type CommGraphPairPages = ReadonlyMap<string | null, CommGraphPairPage | null>;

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
  /** The pages to read now, the same object for as long as they are asked for. */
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
  const { feeds, isDeleted, own } = graph;
  const edge = edgeOf(own);
  if (edge === null) return null;
  const end = readAheadEnd(own, edge);
  const span = spanFrom(end, end, reachesAt(feeds, end));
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
    next = { ...next, ahead: standingAt(next.ahead, end) };
  }
  return withNextRead(next);
}

/**
 * The answer to `read`, unless something else is asked for by now. A page can be
 * from before `arrivals`, what the live feeds brought while it was on its way. A
 * feed that brought none is asked again only when the reader says so.
 */
export function withCommGraphPairPages(
  history: CommGraphPairHistory,
  read: CommGraphPairRead,
  pages: CommGraphPairPages,
  arrivals: ReadonlyArray<StretchRow>,
): CommGraphPairHistory {
  const { ahead, edge, isDeleted, reading, span } = history;
  if (reading !== read) return history;
  const isAhead = read.into === "ahead";
  const piece = isAhead ? ahead : span;
  const reaches = new Map(piece.reaches);
  let added: ReadonlyArray<StretchRow> = [];
  for (const [feed, page] of pages) {
    const reach = reaches.get(feed);
    if (page === null || reach === undefined) continue;
    const range = { from: page.next, to: read.before };
    const missed = arrivals.filter(
      (row) => row.environmentId === feed && isWithin(range, row),
    );
    // More can be deleted by now than when the page was read.
    const rows = withCommGraphPairRows(page.rows, missed).filter(
      (row) => !isDeleted(row),
    );
    // A page on the way down to `span` can reach into it, and bring that again.
    const held = isAhead ? countRowsTo(rows, span.to, false) : 0;
    const isSilent = countRowsTo(rows, edge, false) <= held;
    reaches.set(feed, {
      before: page.next,
      silentPages: isSilent ? reach.silentPages + 1 : 0,
    });
    added = withCommGraphPairRows(added, rows);
  }
  const hasFailed = [...pages.values()].includes(null);
  const older = { ...withReaches(piece, reaches, added), hasFailed };
  if (!isAhead) {
    // A page with something to show is as much as the reader asked for.
    const isAsked =
      countRowsTo(older.rows, edge, false) <=
      countRowsTo(span.rows, edge, false);
    return withNextRead({
      ...history,
      span: { ...older, isAsked: isAsked && canGoOn(older) },
    });
  }
  const { from, to } = older;
  if (from !== null && compareStretchPlaces(from, span.to) > 0) {
    return withNextRead({
      ...history,
      ahead: { ...older, isAsked: canGoOn(older) },
    });
  }
  // The graph can have gone further by now. As long as it is beyond what was
  // read, the silent pages go on counting.
  const isWhole = compareStretchPlaces(edge, to) <= 0;
  const next = isWhole
    ? spanFrom(to, to, reachesAt([...reaches.keys()], to))
    : standingAt(older, to);
  return withNextRead({
    ...history,
    ahead: { ...next, isAsked: canGoOn(next) },
    span: {
      ...span,
      to,
      rows: [
        ...span.rows,
        ...older.rows.slice(countRowsTo(older.rows, span.to, false)),
      ],
      isAsked: span.isAsked && span.from !== null,
    },
  });
}

/** The reader asks for more, and for all that had stopped to go on. */
export function withCommGraphPairAsked(
  history: CommGraphPairHistory,
): CommGraphPairHistory {
  const asked = (piece: PairSpan): PairSpan => ({
    ...piece,
    isAsked: true,
    reaches: withEachReach(piece.reaches, { silentPages: 0 }),
  });
  return withNextRead({
    ...history,
    span: asked(history.span),
    ahead: asked(history.ahead),
  });
}

/** How the reads stand, for the control that asks for more. */
export function commGraphPairReadState({
  ahead,
  reading,
  span,
}: CommGraphPairHistory): {
  readonly hasFailed: boolean;
  /** Pages that the reader waits for are being read. */
  readonly isLoading: boolean;
  /** So many pages had nothing to show that the reader is to ask again. */
  readonly isPaused: boolean;
} {
  return {
    hasFailed: span.hasFailed || ahead.hasFailed,
    isLoading: reading !== null && span.isAsked,
    isPaused: [span, ahead].some(
      (piece) => piece.from !== null && feedsToRead(piece).length === 0,
    ),
  };
}

/**
 * Messages of the pair that the live feeds have brought, in any order. One
 * counts only where its feed was read. The graph takes in those after that, and
 * those before come with their page.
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
  const from = placeOfStretchRow(rows[0]);
  return withNextRead({
    ...history,
    span: {
      ...spanFrom(from, span.to, reachesAt([...span.reaches.keys()], from)),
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

/** Nothing held yet, and what comes before `from` to be read. */
function spanFrom(
  from: StretchPlace,
  to: StretchPlace,
  reaches: PairReaches,
): PairSpan {
  return {
    from,
    to,
    rows: [],
    reaches,
    beyond: [],
    isAsked: true,
    hasFailed: false,
  };
}

const reachesAt = (
  feeds: ReadonlyArray<string | null>,
  place: StretchPlace,
): PairReaches =>
  new Map(feeds.map((feed) => [feed, { before: place, silentPages: 0 }]));

/** `piece` with nothing in it and all to be read from `place` back. */
function standingAt(piece: PairSpan, place: StretchPlace): PairSpan {
  return {
    ...piece,
    from: place,
    to: place,
    rows: [],
    reaches: withEachReach(piece.reaches, { before: place }),
    beyond: [],
  };
}

function withEachReach(
  reaches: PairReaches,
  change: Partial<CountedReach>,
): PairReaches {
  return new Map(
    [...reaches].map(([feed, reach]) => [feed, { ...reach, ...change }]),
  );
}

/** `piece` with its feeds read back as far as `reaches`, which brought `added`. */
function withReaches(
  piece: PairSpan,
  reaches: PairReaches,
  added: ReadonlyArray<StretchRow>,
): PairSpan {
  const from = pairReachHolding(reaches.values())?.before ?? null;
  const rows = withCommGraphPairRows([...piece.beyond, ...piece.rows], added);
  const start = from === null ? 0 : countRowsTo(rows, from, false);
  return {
    ...piece,
    from,
    rows: rows.slice(start),
    reaches,
    beyond: rows.slice(0, start),
  };
}

/** The feeds that hold `piece` where it is, without those the reader must ask. */
function feedsToRead({ from, reaches }: PairSpan): Array<string | null> {
  return [...reaches].flatMap(([feed, reach]) =>
    from !== null &&
    reach.before !== null &&
    compareStretchPlaces(reach.before, from) === 0 &&
    reach.silentPages < SILENT_PAGES
      ? [feed]
      : [],
  );
}

const canGoOn = (piece: PairSpan): boolean =>
  !piece.hasFailed && feedsToRead(piece).length > 0;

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
        compareStretchPlaces(next.before, reading.before) === 0 &&
        next.feeds.length === reading.feeds.length &&
        next.feeds.every((feed) => reading.feeds.includes(feed));
  return isSame ? history : { ...history, reading: next };
}

/** Where the two parts do not meet, what is missing comes before all else. */
function nextRead(history: CommGraphPairHistory): CommGraphPairRead | null {
  const { ahead, span } = history;
  if (isCommGraphPairHistoryWhole(history) && span.isAsked) {
    const read = readInto("span", span);
    if (read !== null) return read;
  }
  return ahead.isAsked && isMissingAhead(history)
    ? readInto("ahead", ahead)
    : null;
}

function readInto(
  into: CommGraphPairRead["into"],
  piece: PairSpan,
): CommGraphPairRead | null {
  const feeds = feedsToRead(piece);
  return piece.from === null || feeds.length === 0
    ? null
    : { before: piece.from, feeds, into };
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
    span: { ...span, rows: kept(span.rows), beyond: kept(span.beyond) },
    ahead: { ...ahead, rows: kept(ahead.rows), beyond: kept(ahead.beyond) },
    isDeleted,
  };
}

/** `piece` with those of `arrivals` that stand where their feed was read. */
function withArrivals(
  piece: PairSpan,
  arrivals: ReadonlyArray<StretchRow>,
): PairSpan {
  const { from, reaches, to } = piece;
  const read = arrivals.filter((row) => {
    const reach = reaches.get(row.environmentId);
    return reach !== undefined && isWithin({ from: reach.before, to }, row);
  });
  const isShown = (row: StretchRow) =>
    isReadBackTo(from, placeOfStretchRow(row));
  const rows = withCommGraphPairRows(piece.rows, read.filter(isShown));
  const beyond = withCommGraphPairRows(
    piece.beyond,
    read.filter((row) => !isShown(row)),
  );
  return rows === piece.rows && beyond === piece.beyond
    ? piece
    : { ...piece, rows, beyond };
}

function isWithin(
  { from, to }: Pick<PairSpan, "from" | "to">,
  row: StretchRow,
): boolean {
  const place = placeOfStretchRow(row);
  return compareStretchPlaces(place, to) < 0 && isReadBackTo(from, place);
}
