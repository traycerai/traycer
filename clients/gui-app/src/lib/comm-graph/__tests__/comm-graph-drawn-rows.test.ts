import { describe, expect, it } from "vitest";
import {
  commGraphDrawnRange,
  nextCommGraphDrawnRows,
  NO_COMM_GRAPH_ROWS_DRAWN,
  withCommGraphRowsInView,
  type CommGraphDrawnRows,
} from "@/lib/comm-graph/comm-graph-drawn-rows";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { live } from "@/lib/comm-graph/__tests__/held-stretch-fixture";

/** So many rows fill the reader's view. */
const VIEW = 20;

/** Rows numbered `from` to `to`, one at each time. */
function rowsAt(from: number, to: number): CommGraphEvent[] {
  return Array.from({ length: to - from + 1 }, (_, index) =>
    live(`row-${from + index}`, from + index, from + index),
  );
}

/** `count` rows that come late, all sent at `time`, after the row of then. */
function lateRows(count: number, time: number): CommGraphEvent[] {
  return Array.from({ length: count }, (_, index) =>
    live(`z-late-${index}`, time, 10_000 + index),
  );
}

const follow = (
  drawn: CommGraphDrawnRows,
  events: ReadonlyArray<CommGraphEvent>,
): CommGraphDrawnRows =>
  nextCommGraphDrawnRows(drawn, {
    events,
    initialHistoryCaughtUp: true,
    jumps: 0,
  });

const opened = (events: ReadonlyArray<CommGraphEvent>): CommGraphDrawnRows =>
  follow(NO_COMM_GRAPH_ROWS_DRAWN, events);

const rowsOf = (drawn: CommGraphDrawnRows): ReadonlyArray<CommGraphEvent> => {
  const { end, start } = commGraphDrawnRange(drawn);
  return drawn.events.slice(start, end);
};

/** Has the reader scroll to `first` of the drawn rows, or as far as it goes. */
function scrollTo(drawn: CommGraphDrawnRows, to: number): CommGraphDrawnRows {
  const count = rowsOf(drawn).length;
  const first = Math.max(0, Math.min(to, count - VIEW));
  const below = count - VIEW - first;
  return withCommGraphRowsInView(drawn, {
    first,
    isNearTop: first <= VIEW,
    isNearBottom: below <= VIEW,
    isAtBottom: below <= 0,
  });
}

const scrollBy = (
  drawn: CommGraphDrawnRows,
  rows: number,
): CommGraphDrawnRows => {
  return scrollTo(drawn, commGraphDrawnRange(drawn).reading + rows);
};

describe("the rows a panel draws", () => {
  it("are no more after a burst of late messages, wherever it lands", () => {
    const events = rowsAt(1, 500);
    const drawn = scrollTo(opened(events), 40);
    expect(rowsOf(drawn)).toEqual(rowsAt(401, 500));

    for (const time of [10, 420, 441, 460, 500]) {
      const late = lateRows(5_000, time);
      const place = events.findIndex((row) => row.timestamp > time);
      const at = place === -1 ? events.length : place;
      const after = follow(drawn, [
        ...events.slice(0, at),
        ...late,
        ...events.slice(at),
      ]);
      expect(rowsOf(after)).toHaveLength(100);
      expect(after.reading).toEqual(events[440]);
    }
  });

  it("end with the newest for a reader at the bottom, wherever late messages land", () => {
    const atBottom = scrollTo(opened(rowsAt(1, 250)), 250);
    const events = [
      ...rowsAt(1, 240),
      ...lateRows(101, 240),
      ...rowsAt(241, 250),
    ];
    const drawn = follow(atBottom, events);
    expect(rowsOf(drawn)).toEqual(events.slice(-100));

    // With room for those to come.
    const later = [...events, ...rowsAt(251, 500)];
    expect(rowsOf(follow(drawn, later)).at(-1)).toEqual(rowsAt(350, 350)[0]);
  });

  it("are no more in a short list either, for a reader away from its bottom", () => {
    const drawn = scrollTo(opened(rowsAt(1, 30)), 0);
    const later = [31, 60, 500].reduce(
      (current, newest) => follow(current, rowsAt(1, newest)),
      drawn,
    );
    expect(rowsOf(later)).toEqual(rowsAt(1, 30));

    expect(rowsOf(scrollTo(later, 1))).toEqual(rowsAt(1, 130));
  });

  it("go one step on from a reader at the bottom, however much arrives", () => {
    const atBottom = scrollTo(opened(rowsAt(1, 30)), 30);
    const later = [31, 60, 5_000].reduce(
      (current, newest) => follow(current, rowsAt(1, newest)),
      atBottom,
    );
    expect(rowsOf(later)).toEqual(rowsAt(1, 130));
  });

  it("are limited however far the reader scrolls, and reach both ends", () => {
    let drawn = opened(rowsAt(1, 2_000));
    let most = 0;
    const scrollAll = (rows: number) => {
      let last: CommGraphEvent | null = null;
      while (last !== drawn.reading) {
        last = drawn.reading;
        drawn = scrollBy(drawn, rows);
        most = Math.max(most, rowsOf(drawn).length);
      }
    };

    scrollAll(-VIEW);
    expect(rowsOf(drawn).at(0)).toEqual(rowsAt(1, 1)[0]);
    scrollAll(VIEW);
    expect(rowsOf(drawn).at(-1)).toEqual(rowsAt(2_000, 2_000)[0]);
    expect(most).toBeLessThanOrEqual(400);
  });

  it("are as many around the next message once the one being read has left", () => {
    const drawn = scrollTo(opened(rowsAt(1, 500)), 49);
    expect(drawn.reading).toEqual(rowsAt(450, 450)[0]);

    const next = follow(drawn, [...rowsAt(1, 440), ...rowsAt(471, 600)]);
    expect(rowsOf(next)).toEqual([...rowsAt(392, 440), ...rowsAt(471, 521)]);

    const last = follow(next, rowsAt(1, 440));
    expect(rowsOf(last)).toEqual(rowsAt(391, 440));
    expect(last.reading).toEqual(rowsAt(440, 440)[0]);
  });
});
