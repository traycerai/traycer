import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphCursorForEvent,
  commGraphEventKey,
  commGraphRowsAround,
  commGraphUpperBoundIndex,
} from "@/lib/comm-graph/comm-graph-timeline";

/** A panel's list opens with so many rows, and grows by as many. */
export const COMM_GRAPH_DRAWN_ROWS_STEP = 100;

/** The most rows kept out of view on the side the reader scrolls away from. */
const ROWS_LEFT_BEHIND = 2 * COMM_GRAPH_DRAWN_ROWS_STEP;

export type CommGraphRowEdge = "bottom" | "top";

/**
 * Which rows a panel draws: so many on either side of the message being read.
 * Nothing but the reader's own scrolling changes how many, so whatever arrives
 * or leaves, and wherever, the panel draws no more for it.
 *
 * One agent can own most of a long feed, and a row costs far more to draw than
 * to hold.
 */
export interface CommGraphDrawnRows {
  readonly events: ReadonlyArray<CommGraphEvent>;
  /**
   * The last row for a reader at the bottom of the list, and otherwise the first
   * in view. One of `events`, and `null` only without any.
   */
  readonly reading: CommGraphEvent | null;
  /** Which edge of it the list keeps in place. */
  readonly edge: CommGraphRowEdge;
  /** How many are drawn down to `reading`, where there are as many. */
  readonly before: number;
  /** How many are drawn after it, where there are as many. */
  readonly after: number;
  /** Whether the backlog behind `events` was in, or nothing was to come. */
  readonly settled: boolean;
  /** The person's own moves of the play position that `events` followed. */
  readonly jumps: number;
  /** Grows by one each time the panel opens at its newest row. */
  readonly openings: number;
}

export const NO_COMM_GRAPH_ROWS_DRAWN: CommGraphDrawnRows = {
  events: [],
  reading: null,
  edge: "bottom",
  before: 0,
  after: 0,
  settled: false,
  jumps: 0,
  openings: 0,
};

/** What of the drawn rows the reader has in view. */
export interface CommGraphRowsInView {
  /** The first of them, counted among the drawn ones. */
  readonly first: number;
  /** Whether the first drawn row is within a view's height of it. */
  readonly isNearTop: boolean;
  /** Whether the last one is. */
  readonly isNearBottom: boolean;
  readonly isAtBottom: boolean;
}

/** The drawn rows as indexes, from `start` up to `end`. */
export function commGraphDrawnRange({
  after,
  before,
  events,
  reading,
}: CommGraphDrawnRows): {
  readonly start: number;
  readonly end: number;
  /** Which of the drawn rows `reading` is. */
  readonly reading: number;
} {
  const place =
    reading === null
      ? 0
      : commGraphUpperBoundIndex(events, commGraphCursorForEvent(reading));
  const start = Math.max(0, place - before);
  return {
    start,
    end: Math.min(events.length, place + after),
    reading: place - 1 - start,
  };
}

/**
 * The panel opens at the newest rows once the backlog is in, and again when an
 * empty list gets its first rows. From then on it stays with the message being
 * read, so the feed alone never takes the reader away.
 *
 * Otherwise only the person's own move of the play position opens it again, and
 * only when the row it moved to is far from the drawn ones.
 */
export function nextCommGraphDrawnRows(
  held: CommGraphDrawnRows,
  input: {
    readonly events: ReadonlyArray<CommGraphEvent>;
    readonly initialHistoryCaughtUp: boolean;
    readonly jumps: number;
  },
): CommGraphDrawnRows {
  const { events, initialHistoryCaughtUp, jumps } = input;
  // An authority handoff empties the list while its new source catches up, so
  // its rows open the panel afresh. With rows held, a reconnect does not.
  const settled = initialHistoryCaughtUp || (events.length > 0 && held.settled);
  if (
    held.events === events &&
    held.settled === settled &&
    held.jumps === jumps
  ) {
    return held;
  }
  const newest: CommGraphDrawnRows = {
    events,
    reading: events.at(-1) ?? null,
    edge: "bottom",
    before: COMM_GRAPH_DRAWN_ROWS_STEP,
    after: COMM_GRAPH_DRAWN_ROWS_STEP,
    settled,
    jumps,
    openings: held.openings,
  };
  if (!settled || events.length === 0) return newest;
  const isOpening =
    !held.settled ||
    held.reading === null ||
    (jumps !== held.jumps &&
      newestKey(events) !== newestKey(held.events) &&
      isFarFromDrawn(held, events));
  return isOpening
    ? { ...newest, openings: held.openings + 1 }
    : {
        ...held,
        events,
        reading: rowInPlaceOf(held.reading, events),
        settled,
        jumps,
      };
}

/**
 * The drawn rows for what the reader has in view: one step more at an end they
 * are near, and fewer at the one they left behind. Below, rows that are yet to
 * come count only for a reader at the bottom, whom nothing else would bring
 * there. The same object where nothing changes.
 */
export function withCommGraphRowsInView(
  drawn: CommGraphDrawnRows,
  { first, isAtBottom, isNearBottom, isNearTop }: CommGraphRowsInView,
): CommGraphDrawnRows {
  const { end, start } = commGraphDrawnRange(drawn);
  const edge = isAtBottom ? "bottom" : "top";
  const place = isAtBottom ? end : start + first + 1;
  const step = COMM_GRAPH_DRAWN_ROWS_STEP;
  const drawnTo = isNearBottom ? end + step : end;
  const rowsAbove = first + (isNearTop ? step : 0);
  const rowsAfter =
    (isAtBottom ? drawnTo : Math.min(drawnTo, drawn.events.length)) - place;
  const reading = drawn.events[place - 1];
  const before =
    (isNearBottom ? Math.min(rowsAbove, ROWS_LEFT_BEHIND) : rowsAbove) +
    (place - start - first);
  const after = isNearTop ? Math.min(rowsAfter, ROWS_LEFT_BEHIND) : rowsAfter;
  return reading === drawn.reading &&
    edge === drawn.edge &&
    before === drawn.before &&
    after === drawn.after
    ? drawn
    : { ...drawn, reading, edge, before, after };
}

function newestKey(events: ReadonlyArray<CommGraphEvent>): string | null {
  const newest = events.at(-1);
  return newest === undefined ? null : commGraphEventKey(newest);
}

/** `row`, or once it has left `events` the next one, or else the last. */
function rowInPlaceOf(
  row: CommGraphEvent,
  events: ReadonlyArray<CommGraphEvent>,
): CommGraphEvent {
  const { before } = commGraphRowsAround(events, commGraphCursorForEvent(row));
  return events[Math.min(before, events.length - 1)];
}

/**
 * Whether the newest of `events` is further from the rows drawn in `held` than
 * one step: past the newest of them, or back before the oldest.
 */
function isFarFromDrawn(
  held: CommGraphDrawnRows,
  events: ReadonlyArray<CommGraphEvent>,
): boolean {
  const { end, start } = commGraphDrawnRange(held);
  const placeOf = (event: CommGraphEvent) =>
    commGraphRowsAround(events, commGraphCursorForEvent(event));
  const from = placeOf(held.events[start]).before;
  const to = placeOf(held.events[end - 1]).after;
  return from === to || events.length - to > COMM_GRAPH_DRAWN_ROWS_STEP;
}
