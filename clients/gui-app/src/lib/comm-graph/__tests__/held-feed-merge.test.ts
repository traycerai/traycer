import { describe, expect, it } from "vitest";
import { at, paged } from "@/lib/comm-graph/__tests__/held-stretch-fixture";
import {
  heldRangeFromMemory,
  mergeHeldRanges,
  type HeldRange,
} from "@/lib/comm-graph/held-feed-merge";
import { commGraphCursorForEvent } from "@/lib/comm-graph/comm-graph-timeline";
import type { StretchEdge, StretchRow } from "@/lib/comm-graph/held-stretch";

const END: StretchEdge = { kind: "end" };

function from(capturedAt: number, eventId: string): StretchEdge {
  return { kind: "more", from: at(capturedAt, eventId) };
}

function range(
  rows: ReadonlyArray<StretchRow>,
  older: StretchEdge,
  newer: StretchEdge,
): HeldRange {
  return { rows, older, newer };
}

function eventIds(
  ranges: ReadonlyArray<HeldRange>,
): ReadonlyArray<string | undefined> {
  return mergeHeldRanges(ranges).rows.map((event) => event.eventId);
}

const A = paged("a", 10, 1);
const B = paged("b", 20, 2);
const C = paged("c", 30, 3);
const D = paged("d", 40, 4);
const E = paged("e", 50, 5);

describe("mergeHeldRanges", () => {
  it("keeps the array of a lone feed, and says where more lies", () => {
    const rows = [B, C];

    const merged = mergeHeldRanges([range(rows, from(20, "b"), END)]);

    expect(merged.rows).toBe(rows);
    expect(merged).toMatchObject({ older: from(20, "b"), newer: END });
  });

  it("keeps only what both feeds cover, the edges' own rows included", () => {
    const early = range([A, B, C, D], from(10, "a"), from(40, "d"));
    const late = range([B, C, D, E], from(20, "b"), from(50, "e"));

    for (const ranges of [
      [early, late],
      [late, early],
    ]) {
      expect(eventIds(ranges)).toEqual(["b", "c", "d"]);
      expect(mergeHeldRanges(ranges)).toMatchObject({
        older: from(20, "b"),
        newer: from(40, "d"),
      });
    }
  });

  it("says more where one feed has more, and end where both end", () => {
    const whole = range([A, B], END, END);

    expect(mergeHeldRanges([whole, range([C], END, END)])).toMatchObject({
      older: END,
      newer: END,
    });
    expect(
      mergeHeldRanges([whole, range([B], from(20, "b"), from(20, "b"))]),
    ).toMatchObject({ older: from(20, "b"), newer: from(20, "b") });
  });

  it("gives a message both hold once, in the order sent, ties by event id", () => {
    const first = paged("first", 20, 9);
    const last = paged("last", 20, 8);

    expect(
      eventIds([
        range([last, C], END, END),
        range([A, first, last, C], END, END),
      ]),
    ).toEqual(["a", "first", "last", "c"]);
  });
});

describe("a stretch of an environment history", () => {
  it("takes a bounded range around replay without passing the full arm to the graph", () => {
    const arm = Array.from({ length: 5_000 }, (_, index) =>
      paged(String(index), index, index),
    );
    const held = heldRangeFromMemory(arm, commGraphCursorForEvent(arm[2_999]));

    expect(held.rows).toHaveLength(2_250);
    expect(held.rows[0]).toBe(arm[1_000]);
    expect(held.rows.at(-1)).toBe(arm[3_249]);
    expect(held.older).toEqual(from(1_000, "1000"));
    expect(held.newer).toEqual(from(3_249, "3249"));
  });
});
