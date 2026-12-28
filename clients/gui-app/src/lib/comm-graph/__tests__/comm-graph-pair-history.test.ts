import { describe, expect, it } from "vitest";
import {
  followCommGraphPairHistory,
  mergeCommGraphPairPages,
  readTeamPairPage,
  openCommGraphPairHistory,
  trimCommGraphPairHistory,
  withCommGraphPairPage,
  type CommGraphPairHistory,
  type CommGraphPairRow,
} from "@/lib/comm-graph/comm-graph-pair-history";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { HeldRange } from "@/lib/comm-graph/held-feed-merge";
import type { StretchPlace, StretchRow } from "@/lib/comm-graph/held-stretch";
import { at, live } from "@/lib/comm-graph/__tests__/held-stretch-fixture";

/** Every third message is another pair's. */
function rowAt(time: number): StretchRow {
  const row = live(`own-${String(time)}`, time, time);
  return time % 3 === 0 ? { ...row, receiverAgentId: "k-third" } : row;
}

function rowsAt(from: number, to: number): StretchRow[] {
  return Array.from({ length: to - from + 1 }, (_, index) =>
    rowAt(from + index),
  );
}

function teamRowAt(time: number): StretchRow {
  return live(`team-${String(time)}`, time, time);
}

const placeAt = (time: number): StretchPlace => at(time, `own-${String(time)}`);

const isOfPair = (event: CommGraphEvent): boolean =>
  event.receiverAgentId === "k-receiver";

/** What the graph holds, with older messages before it. */
function holding(from: number, to: number): HeldRange {
  return {
    rows: rowsAt(from, to),
    older: { kind: "more", from: placeAt(from) },
    newer: { kind: "end" },
  };
}

function opened(own: HeldRange): CommGraphPairHistory {
  const history = openCommGraphPairHistory(own);
  if (history === null) throw new Error("expected older messages");
  return history;
}

/** The messages from `from` up to where `own` begins, read. */
function readBack(own: HeldRange, from: number): CommGraphPairHistory {
  const history = opened(own);
  return withCommGraphPairPage(
    history,
    {
      rows: rowsAt(from, history.end.capturedAt - 1),
      next: placeAt(from),
    },
    isOfPair,
  );
}

function follow(
  history: CommGraphPairHistory,
  own: HeldRange,
  isAtNewest: boolean,
): CommGraphPairHistory | null {
  return followCommGraphPairHistory({
    history,
    own,
    isOfPair,
    isAtNewest,
  });
}

const timesOf = (rows: ReadonlyArray<CommGraphPairRow>): number[] =>
  rows.map((row) => row.timestamp);

describe("a pair's older messages", () => {
  it("has none to ask for where the graph holds the first message", () => {
    expect(
      openCommGraphPairHistory({
        ...holding(1, 9),
        older: { kind: "end" },
      }),
    ).toBeNull();
  });

  it("goes on from a page without one of the pair's messages, until the last page", () => {
    const history = opened(holding(100, 200));
    const none = { rows: [rowAt(99)], next: placeAt(99) };

    const walked = withCommGraphPairPage(history, none, isOfPair);
    expect(walked).toMatchObject({
      rows: [],
      from: placeAt(99),
      state: "loading",
    });

    expect(
      withCommGraphPairPage(walked, { rows: [], next: null }, isOfPair),
    ).toMatchObject({ from: null, state: "ready" });
  });

  it("takes over the pair's messages that the graph lets go", () => {
    const history = readBack(holding(100, 200), 90);

    const followed = follow(history, holding(105, 210), false);

    expect(timesOf(followed?.rows ?? [])).toEqual([
      91, 92, 94, 95, 97, 98, 100, 101, 103, 104,
    ]);
    expect(followed).toMatchObject({ from: placeAt(90), end: placeAt(105) });
  });

  it("gives up the messages the graph reads itself, and all of them once it is further back", () => {
    const history = readBack(holding(100, 200), 90);

    expect(
      timesOf(follow(history, holding(95, 195), false)?.rows ?? []),
    ).toEqual([91, 92, 94]);
    expect(follow(history, holding(90, 190), false)).toBeNull();
    expect(
      follow(history, { ...holding(1, 200), older: { kind: "end" } }, false),
    ).toBeNull();
  });

  it("starts over once the graph holds nothing that joins on", () => {
    const history = readBack(holding(100, 200), 90);

    expect(follow(history, holding(200, 300), false)).not.toBeNull();
    expect(follow(history, holding(201, 300), false)).toBeNull();
  });

  it("puts a team's messages among them only as far as the person's page reaches", () => {
    const arm = [80, 93, 99, 100, 150].map(teamRowAt);
    const own = holding(100, 200);
    const sides = { a: ["k-sender"], b: ["k-receiver"] };
    const first = { rows: rowsAt(90, 99), next: placeAt(90) };
    const team = readTeamPairPage([arm], sides, placeAt(100));
    const openedHistory = opened(own);
    const history = withCommGraphPairPage(
      openedHistory,
      mergeCommGraphPairPages(first, team),
      isOfPair,
    );

    expect(timesOf(history.rows)).toEqual([91, 92, 93, 94, 95, 97, 98, 99]);
    expect(history.from).toEqual(placeAt(90));

    const complete = withCommGraphPairPage(
      history,
      mergeCommGraphPairPages(
        { rows: [], next: null },
        readTeamPairPage([arm], sides, placeAt(90)),
      ),
      isOfPair,
    );
    expect(timesOf(complete.rows)).toEqual([
      80, 91, 92, 93, 94, 95, 97, 98, 99,
    ]);
    expect(complete.from).toBeNull();
  });

  it("pages through a full arm without giving its whole history to the panel", () => {
    const arm = Array.from({ length: 200 }, (_, index) => teamRowAt(index + 1));
    const sides = { a: ["k-sender"], b: ["k-receiver"] };
    const first = readTeamPairPage([arm], sides, placeAt(300));
    expect(timesOf(first.rows)).toEqual(
      Array.from({ length: 50 }, (_, index) => index + 151),
    );
    const next = first.next;
    if (next === null) throw new Error("expected another older page");
    expect(timesOf(readTeamPairPage([arm], sides, next).rows)).toEqual(
      Array.from({ length: 50 }, (_, index) => index + 101),
    );
  });

  it("shows a message that both feeds hold once", () => {
    const first = { rows: [rowAt(97), rowAt(98)], next: null };
    const team = { rows: [rowAt(98)], next: null };
    expect(timesOf(mergeCommGraphPairPages(first, team).rows)).toEqual([
      97, 98,
    ]);
  });

  it("keeps the newest 100 for a reader at the newest end, and reads on from there", () => {
    const history = {
      ...readBack(holding(400, 500), 100),
      state: "loading" as const,
    };

    const trimmed = trimCommGraphPairHistory(history);

    const { rows } = trimmed;
    expect(rows).toHaveLength(100);
    expect(timesOf(rows).at(-1)).toBe(398);
    expect(trimmed.from?.capturedAt).toBe(rows[0].timestamp);
    expect(trimmed.state).toBe("ready");
    // So it is however long the panel stays open there.
    const later = follow(trimmed, holding(450, 550), true);
    expect(later?.rows).toHaveLength(100);
    expect(timesOf(later?.rows ?? []).at(-1)).toBe(449);
  });
});
