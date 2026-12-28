import { describe, expect, it } from "vitest";
import {
  commGraphPairReadState,
  commGraphPairShownCount,
  followCommGraphPairHistory,
  isCommGraphPairHistoryWhole,
  openCommGraphPairHistory,
  trimCommGraphPairHistory,
  withCommGraphPairArrivals,
  withCommGraphPairAsked,
  withCommGraphPairFailure,
  withCommGraphPairPage,
  type CommGraphPairGraph,
  type CommGraphPairHistory,
  type CommGraphPairRead,
} from "@/lib/comm-graph/comm-graph-pair-history";
import type { StretchPlace, StretchRow } from "@/lib/comm-graph/held-stretch";
import { at, live } from "@/lib/comm-graph/__tests__/held-stretch-fixture";

const rowAt = (time: number): StretchRow => live(`row-${time}`, time, time);
const placeAt = (time: number): StretchPlace => at(time, `row-${time}`);

/** Messages sent at `from` to `to`, one at each time, all the pair's. */
function rowsAt(from: number, to: number): StretchRow[] {
  return Array.from({ length: to - from + 1 }, (_, index) =>
    rowAt(from + index),
  );
}

const nothingDeleted = (): boolean => false;

/** The graph's 1,000 messages from `from` on, with older ones before them. */
function graphFrom(from: number): CommGraphPairGraph {
  return {
    own: {
      rows: rowsAt(from, from + 999),
      older: { kind: "more", from: placeAt(from) },
      newer: { kind: "end" },
    },
    isDeleted: nothingDeleted,
  };
}

function opened(graph: CommGraphPairGraph): CommGraphPairHistory {
  const history = openCommGraphPairHistory(graph);
  if (history === null) throw new Error("expected older messages");
  return history;
}

function follow(
  history: CommGraphPairHistory,
  graph: CommGraphPairGraph,
): CommGraphPairHistory {
  const next = followCommGraphPairHistory(history, graph);
  if (next === null) throw new Error("expected what was read to be kept");
  return next;
}

function readingOf({ reading }: CommGraphPairHistory): CommGraphPairRead {
  if (reading === null) throw new Error("expected a page to be asked for");
  return reading;
}

/** Answers what is asked for with every message from `from` on. */
function land(
  history: CommGraphPairHistory,
  from: number,
): CommGraphPairHistory {
  const reading = readingOf(history);
  const rows = rowsAt(from, reading.before.capturedAt - 1);
  const page = { rows, next: placeAt(from) };
  return withCommGraphPairPage(history, reading, page, []);
}

/** Four pages with none of the pair's messages, 500 of the feed each. */
function landSilent(history: CommGraphPairHistory): CommGraphPairHistory {
  return [1, 2, 3, 4].reduce((current) => {
    const reading = readingOf(current);
    expect(commGraphPairReadState(current).isPaused).toBe(false);
    const next = placeAt(reading.before.capturedAt - 500);
    return withCommGraphPairPage(current, reading, { rows: [], next }, []);
  }, history);
}

/**
 * Answers a read up to the graph with a page that reaches back to 1,000, after
 * the graph has moved on to `from`.
 */
function landAsEdgeMoves(
  history: CommGraphPairHistory,
  from: number,
  rows: ReadonlyArray<StretchRow>,
): CommGraphPairHistory {
  const graph = graphFrom(from);
  const page = { rows, next: placeAt(1_000) };
  return follow(
    withCommGraphPairPage(follow(history, graph), readingOf(history), page, []),
    graph,
  );
}

/** The graph from 1,000 on, and the pages back to 800 read. */
const readBack = (): CommGraphPairHistory =>
  land(land(opened(graphFrom(1_000)), 1_000), 800);

const timesOf = (rows: ReadonlyArray<StretchRow>): number[] =>
  rows.map((row) => row.timestamp);
const timesFrom = (from: number, to: number): number[] =>
  timesOf(rowsAt(from, to));

describe("a pair's own older messages", () => {
  it("begin some way into the graph's part and are shown strictly before it", () => {
    const asked = opened(graphFrom(1_000));
    expect(asked.reading).toEqual({ before: placeAt(1_200), into: "span" });

    // None of the first page is from before the graph's, so it is read on.
    const covered = land(asked, 1_000);
    expect(commGraphPairShownCount(covered)).toBe(0);
    expect(covered.reading).toEqual({ before: placeAt(1_000), into: "span" });

    const read = land(covered, 800);
    expect(read.reading).toBeNull();
    expect(timesOf(read.span.rows)).toEqual(timesFrom(800, 1_199));
    expect(commGraphPairShownCount(read)).toBe(200);
  });

  it("are none where the graph holds the first message", () => {
    const whole: CommGraphPairGraph = {
      own: { ...graphFrom(1_000).own, older: { kind: "end" } },
      isDeleted: nothingDeleted,
    };
    expect(openCommGraphPairHistory(whole)).toBeNull();
    expect(followCommGraphPairHistory(readBack(), whole)).toBeNull();
  });

  it("go on past the graph's edge once half of what was ahead is used up", () => {
    const read = readBack();
    const early = follow(read, graphFrom(1_099));
    expect(early.reading).toBeNull();
    expect(commGraphPairShownCount(early)).toBe(299);

    const next = follow(early, graphFrom(1_100));
    expect(next.reading).toEqual({ before: placeAt(1_300), into: "ahead" });
    expect(isCommGraphPairHistoryWhole(next)).toBe(true);

    const joined = land(next, 1_100);
    expect(joined.reading).toBeNull();
    expect(timesOf(joined.span.rows)).toEqual(timesFrom(800, 1_299));
  });

  it("read a piece that takes several pages down to the old end, wherever the graph is by then", () => {
    const asked = follow(readBack(), graphFrom(1_100));
    const half = land(asked, 1_250);
    expect(half.reading).toEqual({ before: placeAt(1_250), into: "ahead" });

    const passed = follow(half, graphFrom(1_400));
    expect(passed.reading).toBe(half.reading);
    expect(isCommGraphPairHistoryWhole(passed)).toBe(false);

    const joined = follow(land(passed, 1_150), graphFrom(1_400));
    expect(joined.reading).toEqual({ before: placeAt(1_600), into: "ahead" });
    const whole = land(joined, 1_300);
    expect(isCommGraphPairHistoryWhole(whole)).toBe(true);
    expect(timesOf(whole.span.rows)).toEqual(timesFrom(800, 1_599));
  });

  it("are let go once the graph is back before all of them", () => {
    expect(followCommGraphPairHistory(readBack(), graphFrom(500))).toBeNull();
    // Within reach, the graph's part takes over again.
    const back = follow(readBack(), graphFrom(700));
    expect(commGraphPairShownCount(back)).toBe(0);
  });

  it("pause after as many silent pages as the picture takes, and go on from there", () => {
    const paused = landSilent(opened(graphFrom(5_000)));
    expect(paused.reading).toBeNull();
    expect(commGraphPairReadState(paused).isPaused).toBe(true);

    const asked = withCommGraphPairAsked(paused);
    expect(asked.reading).toEqual({ before: placeAt(3_200), into: "span" });
  });

  it("are not paused once the first message was reached", () => {
    const silent = [500, 400, 300].reduce(
      (history, from) =>
        withCommGraphPairPage(
          history,
          readingOf(history),
          { rows: [], next: placeAt(from) },
          [],
        ),
      opened(graphFrom(1_000)),
    );
    const page = { rows: [], next: null };
    const all = withCommGraphPairPage(silent, readingOf(silent), page, []);

    expect(all.reading).toBeNull();
    expect(commGraphPairReadState(all).isPaused).toBe(false);
  });

  it("pause as well on the way down to the old end, and leave the older ones to be read", () => {
    const paused = landSilent(follow(readBack(), graphFrom(5_000)));
    expect(paused.reading).toBeNull();
    expect(commGraphPairReadState(paused).isPaused).toBe(true);
    expect(follow(paused, graphFrom(5_100)).reading).toBeNull();

    const asked = withCommGraphPairAsked(paused);
    expect(asked.reading).toEqual({ before: placeAt(3_200), into: "ahead" });
    expect(commGraphPairReadState(asked).isLoading).toBe(true);
    const joined = landSilent(asked);
    expect(isCommGraphPairHistoryWhole(joined)).toBe(true);
    expect(joined.reading).toEqual({ before: placeAt(800), into: "span" });
  });

  it.each([
    ["nothing", []],
    ["only what is held", rowsAt(1_000, 1_199)],
  ])(
    "pause as well where the graph moves on before each answer, with %s in it",
    (_what, rows) => {
      const history = [1_800, 2_100, 2_400, 2_700].reduce(
        (current, from) => landAsEdgeMoves(current, from, rows),
        follow(readBack(), graphFrom(1_500)),
      );
      expect(history.reading).toBeNull();
      expect(commGraphPairReadState(history).isPaused).toBe(true);
      expect(timesOf(history.span.rows)).toEqual(timesFrom(800, 1_199));
      expect(follow(history, graphFrom(3_000)).reading).toBeNull();

      const asked = withCommGraphPairAsked(history);
      expect(asked.reading).toEqual({ before: placeAt(2_900), into: "ahead" });
    },
  );

  it("count the silent pages anew once one adds a message before the graph's", () => {
    const pages: ReadonlyArray<[number, StretchRow[]]> = [
      [1_800, []],
      [2_100, []],
      [2_400, []],
      [2_700, rowsAt(2_500, 2_500)],
      [3_000, []],
      [3_300, []],
      [3_600, []],
    ];
    const history = pages.reduce(
      (current, [from, rows]) => landAsEdgeMoves(current, from, rows),
      follow(readBack(), graphFrom(1_500)),
    );
    expect(history.reading).toEqual({ before: placeAt(3_800), into: "ahead" });
  });

  it("go on ahead while the older ones wait for the reader to ask", () => {
    const { reading: _older, ...rest } = landSilent(
      withCommGraphPairAsked(readBack()),
    );
    const next = follow({ ...rest, reading: null }, graphFrom(1_100));
    expect(next.reading).toEqual({ before: placeAt(1_300), into: "ahead" });
    expect(commGraphPairReadState(next)).toEqual({
      hasFailed: false,
      isLoading: false,
      isPaused: true,
    });
    expect(commGraphPairReadState(land(next, 1_100)).isPaused).toBe(true);
  });

  it("ask for a page that failed again only when told to", () => {
    const asked = withCommGraphPairAsked(readBack());
    const reading = readingOf(asked);
    const failed = withCommGraphPairFailure(asked, reading);
    expect(failed.reading).toBeNull();
    expect(land(follow(failed, graphFrom(1_100)), 1_100).reading).toBeNull();

    const again = withCommGraphPairAsked(failed);
    expect(again.reading).toEqual(reading);
    // It says so until the page is there, and that it is being read again.
    expect(commGraphPairReadState(again)).toEqual({
      hasFailed: true,
      isLoading: true,
      isPaused: false,
    });
    // The first request's answer is no answer to the second.
    const page = { rows: rowsAt(600, 799), next: placeAt(600) };
    expect(withCommGraphPairPage(again, reading, page, [])).toBe(again);
    expect(commGraphPairReadState(land(again, 600)).hasFailed).toBe(false);
  });

  it("take in a late message only where they were read, or their page is", () => {
    const late = (time: number) => live(`late-${time}`, time, 9_000);
    const read = readBack();
    expect(withCommGraphPairArrivals(read, [late(700), late(1_250)])).toBe(
      read,
    );
    const added = withCommGraphPairArrivals(read, [late(900), rowAt(901)]);
    expect(
      timesOf(added.span.rows).filter((time) => time === 900),
    ).toHaveLength(2);
    expect(added.span.rows).toHaveLength(401);

    // One that came while the page was on its way counts as far as that goes.
    const deleted = new Set(["late-650"]);
    const asked = withCommGraphPairAsked(
      follow(read, {
        ...graphFrom(1_000),
        isDeleted: ({ eventId }) =>
          eventId !== undefined && deleted.has(eventId),
      }),
    );
    const { span } = withCommGraphPairPage(
      asked,
      readingOf(asked),
      { rows: rowsAt(600, 799), next: placeAt(600) },
      [late(700), late(650), late(500), late(850)],
    );
    expect(
      span.rows.flatMap((row) =>
        row.eventId.startsWith("late") ? [row.timestamp] : [],
      ),
    ).toEqual([700]);
  });

  it("lose what is deleted", () => {
    const after = follow(readBack(), {
      ...graphFrom(1_000),
      isDeleted: ({ eventId }) => eventId === "row-850",
    });

    expect(timesOf(after.span.rows)).toEqual([
      ...timesFrom(800, 849),
      ...timesFrom(851, 1_199),
    ]);
  });

  it("leave out of a page what was deleted before it is taken in", () => {
    const isDeleted = ({ timestamp }: { readonly timestamp: number }) =>
      timestamp < 700 || timestamp >= 1_250;
    const older = follow(withCommGraphPairAsked(readBack()), {
      ...graphFrom(1_000),
      isDeleted,
    });
    expect(timesOf(land(older, 600).span.rows)).toEqual(timesFrom(700, 1_199));

    const ahead = follow(readBack(), { ...graphFrom(1_100), isDeleted });
    expect(timesOf(land(ahead, 1_100).span.rows)).toEqual(
      timesFrom(800, 1_249),
    );
  });

  it("keep the newest ones for a reader who is back, and can be read again", () => {
    const trimmed = trimCommGraphPairHistory(readBack(), 100);
    if (trimmed === null) throw new Error("expected the newest ones");
    expect(commGraphPairShownCount(trimmed)).toBe(100);
    expect(withCommGraphPairAsked(trimmed).reading).toEqual({
      before: placeAt(900),
      into: "span",
    });
    expect(trimCommGraphPairHistory(trimmed, 100)).toBe(trimmed);
    // With the others goes the read for what comes before them.
    const asked = withCommGraphPairAsked(readBack());
    const failed = withCommGraphPairFailure(asked, readingOf(asked));
    for (const reading of [asked, failed]) {
      expect(trimCommGraphPairHistory(reading, 100)).toEqual(trimmed);
    }
    expect(trimCommGraphPairHistory(trimmed, 0)).toBeNull();
  });
});
