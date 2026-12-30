import { describe, expect, it } from "vitest";
import { placeChatReaderAnchor } from "../chat-reader-anchor";
import { chatTimelineLocationForMessage } from "../chat-messages-scroll-helpers";
import {
  computeStableTranscriptListRows,
  EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
} from "../chat-stable-rows";

import {
  constrainTranscriptRowSliceForPinnedRows,
  foldedSliceEdges,
  fillFoldedSlice,
  hasPinnedRowInTranscriptRowSlice,
  planTranscriptRowSlice,
  resolveTranscriptRowSlice,
  seatTranscriptRowSliceAround,
  seatTranscriptRowSliceAtHead,
  seatTranscriptRowSliceAtTail,
  transcriptRowSliceBudget,
  transcriptRowSliceRows,
  WHOLE_TRANSCRIPT_SLICE,
  type ResolvedTranscriptRowSlice,
  type TranscriptRowSlice,
  type TranscriptRowSliceBudget,
  type TranscriptRowSliceView,
} from "@/components/chat/transcript-row-slice";
import { skeletonEntry } from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  unplacedRowKey,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";

const ROW_HEIGHT = 10;

function placeholderRow(ordinal: number): TranscriptListRow {
  return {
    kind: "placeholder",
    key: `row-${ordinal}`,
    ordinal,
    entry: null,
    provenance: "index",
  };
}

function rowsFor(ordinals: readonly number[]): TranscriptListRow[] {
  return ordinals.map(placeholderRow);
}

function rowRange(count: number): TranscriptListRow[] {
  return rowsFor(Array.from({ length: count }, (_, index) => index));
}

function edge(index: number): NonNullable<TranscriptRowSlice["first"]> {
  return { key: `row-${index}`, ordinal: index, indexHint: index };
}

function heightOf(): number {
  return ROW_HEIGHT;
}

// Cap 1000 gives limit 500, span 250 and margin 62.5: 25 rows to a span.
function budgetFor(cap: number): TranscriptRowSliceBudget {
  const budget = transcriptRowSliceBudget(cap);
  if (budget === null) throw new Error("expected a finite budget");
  return budget;
}

function placedView(rowCount: number, scroll: number): TranscriptRowSliceView {
  return {
    scroll,
    viewportHeight: 100,
    contentHeight: rowCount * ROW_HEIGHT,
    firstVisibleIndex: Math.min(rowCount - 1, Math.floor(scroll / ROW_HEIGHT)),
  };
}

function plan(input: {
  rows: readonly TranscriptListRow[];
  slice: TranscriptRowSlice;
  view: (resolved: ResolvedTranscriptRowSlice) => TranscriptRowSliceView;
  following: boolean;
}) {
  const resolved = resolveTranscriptRowSlice(input.rows, input.slice);
  return planTranscriptRowSlice({
    rows: input.rows,
    resolved,
    view: input.view(resolved),
    heightOf,
    budget: budgetFor(1000),
    following: input.following,
  });
}

describe("transcriptRowSliceBudget", () => {
  it("holds the whole chat when nothing caps the list", () => {
    expect(transcriptRowSliceBudget(Number.POSITIVE_INFINITY)).toBeNull();
    expect(transcriptRowSliceBudget(0)).toBeNull();
  });

  it("seats a tail slice about one span tall", () => {
    const rows = rowRange(100);
    const slice = seatTranscriptRowSliceAtTail(rows, heightOf, budgetFor(1000));

    const resolved = resolveTranscriptRowSlice(rows, slice);
    expect(resolved.end).toBe(100);
    expect((resolved.end - resolved.start) * ROW_HEIGHT).toBeGreaterThanOrEqual(
      250,
    );
    expect((resolved.end - resolved.start) * ROW_HEIGHT).toBeLessThanOrEqual(
      250 + ROW_HEIGHT * 2,
    );
  });
});

describe("resolveTranscriptRowSlice", () => {
  it("resolves the whole slice to every row, or to nothing for an empty chat", () => {
    expect(resolveTranscriptRowSlice([], WHOLE_TRANSCRIPT_SLICE)).toEqual({
      start: 0,
      end: 0,
      touchesHead: true,
      touchesTail: true,
    });
    expect(
      resolveTranscriptRowSlice(rowRange(7), WHOLE_TRANSCRIPT_SLICE),
    ).toEqual({ start: 0, end: 7, touchesHead: true, touchesTail: true });
  });

  it("reports touching an end only where the slice reaches it", () => {
    const rows = rowRange(20);

    expect(
      resolveTranscriptRowSlice(rows, { first: edge(5), last: edge(9) }),
    ).toEqual({ start: 5, end: 10, touchesHead: false, touchesTail: false });
    expect(
      resolveTranscriptRowSlice(rows, { first: null, last: edge(9) }),
    ).toMatchObject({ touchesHead: true, touchesTail: false });
    expect(
      resolveTranscriptRowSlice(rows, { first: edge(5), last: null }),
    ).toMatchObject({ touchesHead: false, touchesTail: true });
  });

  it("keeps both edges on the lines containing their events when the index arrives", () => {
    const rows = rowsFor([0, 1, 2, 23, 24, 39, 40]);
    const targets = new Map([
      ["row-7", { key: "row-7", line: "row-2", conversation: "a" }],
      ["row-32", { key: "row-32", line: "row-24", conversation: "b" }],
    ]);
    const slice = {
      first: { ...edge(7), key: unplacedRowKey(7) },
      last: edge(32),
    };
    const skeleton = rowRange(41).map((row) => skeletonEntry(row.key));
    const edges = foldedSliceEdges(rows, slice, skeleton, targets);
    const resolved = resolveTranscriptRowSlice(rows, edges);
    expect(transcriptRowSliceRows(rows, resolved)).toEqual(
      rowsFor([2, 23, 24]),
    );
    const filled = fillFoldedSlice({
      rows,
      resolved,
      budget: budgetFor(1000),
      heightOf,
      minimumRows: 5,
    });
    expect(transcriptRowSliceRows(rows, filled)).toEqual(
      rowsFor([1, 2, 23, 24, 39]),
    );
  });

  it("falls back to the nearest ordinal when an edge's row is gone", () => {
    const rows = rowsFor([0, 1, 2, 3, 4, 6, 7, 8, 9]);

    const resolved = resolveTranscriptRowSlice(rows, {
      first: { key: "renamed-away", ordinal: 5, indexHint: 5 },
      last: { key: "renamed-away-too", ordinal: 5, indexHint: 5 },
    });

    // First edge takes the first row at or after ordinal 5 (row-6, index 5);
    // last edge takes the last row at or before it (row-4, index 4). The ends
    // crossed, so the slice keeps its first row.
    expect(resolved).toMatchObject({ start: 5, end: 6 });

    const wide = resolveTranscriptRowSlice(rows, {
      first: { key: "gone-first", ordinal: 3, indexHint: 3 },
      last: { key: "gone-last", ordinal: 5, indexHint: 5 },
    });
    expect(wide).toMatchObject({ start: 3, end: 5 });
  });

  it("finds an edge by key when its index hint is stale", () => {
    const rows = rowRange(20);

    const resolved = resolveTranscriptRowSlice(rows, {
      first: { key: "row-8", ordinal: 8, indexHint: 2 },
      last: { key: "row-12", ordinal: 12, indexHint: 40 },
    });

    expect(resolved).toMatchObject({ start: 8, end: 13 });
  });

  it("keeps at least one row when the ends crossed", () => {
    const resolved = resolveTranscriptRowSlice(rowRange(20), {
      first: edge(15),
      last: edge(3),
    });

    expect(resolved).toMatchObject({ start: 15, end: 16 });
  });
});

describe("transcriptRowSliceRows", () => {
  it("returns the chat's own array for the whole chat and a sub-array otherwise", () => {
    const rows = rowRange(10);

    expect(
      transcriptRowSliceRows(
        rows,
        resolveTranscriptRowSlice(rows, WHOLE_TRANSCRIPT_SLICE),
      ),
    ).toBe(rows);
    expect(
      transcriptRowSliceRows(
        rows,
        resolveTranscriptRowSlice(rows, { first: edge(2), last: edge(4) }),
      ).map((row) => row.key),
    ).toEqual(["row-2", "row-3", "row-4"]);
  });
});

describe("seating a slice", () => {
  const budget = budgetFor(1000);

  it("seats at the tail and keeps the tail open for rows appended later", () => {
    const rows = rowRange(100);
    const slice = seatTranscriptRowSliceAtTail(rows, heightOf, budget);

    expect(slice.last).toBeNull();
    expect(resolveTranscriptRowSlice(rows, slice)).toMatchObject({
      start: 74,
      end: 100,
      touchesTail: true,
    });

    const grown = rowRange(110);
    expect(resolveTranscriptRowSlice(grown, slice)).toMatchObject({
      start: 74,
      end: 110,
      touchesTail: true,
    });
  });

  it("seats at the head a span tall", () => {
    const rows = rowRange(100);

    expect(
      resolveTranscriptRowSlice(
        rows,
        seatTranscriptRowSliceAtHead(rows, heightOf, budget),
      ),
    ).toMatchObject({
      start: 0,
      end: 25,
      touchesHead: true,
      touchesTail: false,
    });
  });

  it("seats around an index with it near the slice's middle", () => {
    const rows = rowRange(100);

    expect(
      resolveTranscriptRowSlice(
        rows,
        seatTranscriptRowSliceAround(rows, 50, heightOf, budget),
      ),
    ).toMatchObject({ start: 37, end: 63 });
  });

  it("seats a chat shorter than a span as the whole chat", () => {
    const rows = rowRange(10);

    expect(seatTranscriptRowSliceAtTail(rows, heightOf, budget)).toEqual(
      WHOLE_TRANSCRIPT_SLICE,
    );
    expect(seatTranscriptRowSliceAtHead(rows, heightOf, budget)).toEqual(
      WHOLE_TRANSCRIPT_SLICE,
    );
    expect(seatTranscriptRowSliceAround(rows, 5, heightOf, budget)).toEqual(
      WHOLE_TRANSCRIPT_SLICE,
    );
  });
});

describe("planTranscriptRowSlice", () => {
  const middle: TranscriptRowSlice = { first: edge(30), last: edge(69) };

  it("keeps a following slice that touches the tail under the limit", () => {
    expect(
      plan({
        rows: rowRange(40),
        slice: WHOLE_TRANSCRIPT_SLICE,
        view: (resolved) => placedView(resolved.end - resolved.start, 0),
        following: true,
      }),
    ).toBeNull();
  });

  it("moves a following slice that stopped short of the tail, urgently", () => {
    const rows = rowRange(100);

    const result = plan({
      rows,
      slice: { first: null, last: edge(49) },
      view: (resolved) => placedView(resolved.end - resolved.start, 0),
      following: true,
    });

    expect(result?.urgent).toBe(true);
    expect(
      resolveTranscriptRowSlice(rows, result?.slice ?? WHOLE_TRANSCRIPT_SLICE),
    ).toMatchObject({ end: 100, touchesTail: true });
  });

  it("trims a following slice from the top once it outgrows the limit", () => {
    const rows = rowRange(100);

    const result = plan({
      rows,
      slice: WHOLE_TRANSCRIPT_SLICE,
      view: (resolved) => placedView(resolved.end - resolved.start, 0),
      following: true,
    });

    const next = resolveTranscriptRowSlice(
      rows,
      result?.slice ?? WHOLE_TRANSCRIPT_SLICE,
    );
    expect(next.start).toBeGreaterThan(0);
    expect(next.touchesTail).toBe(true);
  });

  it("keeps a detached reader's slice while they stand in the middle of it", () => {
    expect(
      plan({
        rows: rowRange(100),
        slice: middle,
        view: () => placedView(40, 150),
        following: false,
      }),
    ).toBeNull();
  });

  it("re-centres a detached reader near a slice bottom that is not the chat's", () => {
    const rows = rowRange(100);
    const before = resolveTranscriptRowSlice(rows, middle);

    const result = plan({
      rows,
      slice: middle,
      view: () => placedView(40, 250),
      following: false,
    });

    expect(result?.urgent).toBe(false);
    expect(
      resolveTranscriptRowSlice(rows, result?.slice ?? WHOLE_TRANSCRIPT_SLICE)
        .end,
    ).toBeGreaterThan(before.end);
  });

  it("makes the move urgent at the strict bottom edge", () => {
    const result = plan({
      rows: rowRange(100),
      slice: middle,
      view: () => placedView(40, 300),
      following: false,
    });

    expect(result?.urgent).toBe(true);
  });

  it("never treats the chat's own head as an edge to leave", () => {
    expect(
      plan({
        rows: rowRange(100),
        slice: { first: null, last: edge(39) },
        view: () => placedView(40, 0),
        following: false,
      }),
    ).toBeNull();
  });
});

describe("pinned rows in transcript row slices", () => {
  const rows = rowRange(100);
  const heightOf = (): number => 10;
  // limit = 500px (50 rows), span = 250px (25 rows), margin = 62.5px
  const budget: TranscriptRowSliceBudget = {
    limit: 500,
    span: 250,
    margin: 62.5,
  };
  const headSlice = resolveTranscriptRowSlice(rows, {
    first: null,
    last: edge(24),
  });

  it("keeps the absolute reader target across a blocked reveal and indexes the restored slice locally", () => {
    const saved = 85;
    const pin = "row-10";
    const capture = {
      generation: 1,
      reading: null,
      rows: [
        { rowId: rows[saved].key, segmentId: null, screenTop: 20 },
        { rowId: pin, segmentId: null, screenTop: 40 },
      ],
    };
    const candidate = seatTranscriptRowSliceAround(
      rows,
      saved,
      heightOf,
      budget,
    );
    const reveal = (pinnedKeys: readonly string[]) =>
      constrainTranscriptRowSliceForPinnedRows({
        rows,
        current: headSlice,
        candidate,
        targetIndex: saved,
        pinnedKeys,
        heightOf,
        budget,
      });
    const head = transcriptRowSliceRows(rows, headSlice);
    const held = computeStableTranscriptListRows(
      head,
      EMPTY_STABLE_TRANSCRIPT_LIST_ROWS_STATE,
    );
    expect(reveal([pin])).toBeNull();
    const placements = placeChatReaderAnchor(
      capture,
      { rows, listIndex: held.byKey },
      [],
      true,
    );
    expect(placements.map((p) => p.key)).toEqual([rows[saved].key, pin]);
    expect(
      placements.filter((p) => held.byKey.has(p.key)).map((p) => p.key),
    ).toEqual([pin]);
    const allowed = reveal([]);
    if (allowed === null) throw new Error("release did not permit the reveal");
    const resolved = resolveTranscriptRowSlice(rows, allowed);
    const slice = transcriptRowSliceRows(rows, resolved);
    const restored = computeStableTranscriptListRows(slice, held);
    const fresh = new Map(slice.map((row, i) => [row.key, i]));
    expect(restored.byKey).toEqual(fresh);
    expect(restored.byKey.has(pin)).toBe(false);
    expect(resolved.start).toBeGreaterThan(0);
    const key = placements[0].key;
    const target = chatTimelineLocationForMessage(key, restored.byKey, false);
    expect(target).toEqual(chatTimelineLocationForMessage(key, fresh, false));
    expect(target?.index).toBe(saved - resolved.start);
    expect(
      placeChatReaderAnchor(
        capture,
        { rows, listIndex: restored.byKey },
        [],
        true,
      ),
    ).toEqual(placements);
  });

  it("scopes the pin guard to rows present in this list's current slice", () => {
    expect(
      hasPinnedRowInTranscriptRowSlice(rows, headSlice, ["other-tile-row"]),
    ).toBe(false);
    expect(hasPinnedRowInTranscriptRowSlice(rows, headSlice, ["row-60"])).toBe(
      false,
    );
    expect(hasPinnedRowInTranscriptRowSlice(rows, headSlice, ["row-10"])).toBe(
      true,
    );
  });

  it("leaves an explicit reveal unchanged when pinned keys belong to another list", () => {
    const candidate = seatTranscriptRowSliceAtTail(rows, heightOf, budget);

    const constrained = constrainTranscriptRowSliceForPinnedRows({
      rows,
      current: headSlice,
      candidate,
      targetIndex: rows.length - 1,
      pinnedKeys: ["other-tile-row"],
      heightOf,
      budget,
    });

    expect(constrained).toBe(candidate);
  });

  it("expands a nearby explicit reveal to keep a mounted pinned row inside the slice", () => {
    const candidate = seatTranscriptRowSliceAround(rows, 40, heightOf, budget);

    const constrained = constrainTranscriptRowSliceForPinnedRows({
      rows,
      current: headSlice,
      candidate,
      targetIndex: 40,
      pinnedKeys: ["row-10"],
      heightOf,
      budget,
    });

    expect(constrained).not.toBeNull();
    const resolved = resolveTranscriptRowSlice(
      rows,
      constrained ?? WHOLE_TRANSCRIPT_SLICE,
    );
    expect(resolved.start).toBeLessThanOrEqual(10);
    expect(resolved.end).toBeGreaterThan(40);
    expect((resolved.end - resolved.start) * 10).toBeLessThanOrEqual(
      budget.limit,
    );
  });

  it("trims candidate overhang past the target when needed to keep both pin and target within budget.limit", () => {
    const candidate = seatTranscriptRowSliceAround(rows, 52, heightOf, budget);

    const constrained = constrainTranscriptRowSliceForPinnedRows({
      rows,
      current: headSlice,
      candidate,
      targetIndex: 52,
      pinnedKeys: ["row-10"],
      heightOf,
      budget,
    });

    expect(constrained).not.toBeNull();
    const resolved = resolveTranscriptRowSlice(
      rows,
      constrained ?? WHOLE_TRANSCRIPT_SLICE,
    );
    expect(resolved.start).toBeLessThanOrEqual(10);
    expect(resolved.end).toBeGreaterThan(52);
    expect((resolved.end - resolved.start) * 10).toBeLessThanOrEqual(
      budget.limit,
    );
  });

  it("refuses to replace the slice when the target and mounted pinned row cannot both fit under budget.limit", () => {
    const candidate = seatTranscriptRowSliceAtTail(rows, heightOf, budget);

    const constrained = constrainTranscriptRowSliceForPinnedRows({
      rows,
      current: headSlice,
      candidate,
      targetIndex: rows.length - 1,
      pinnedKeys: ["row-5"],
      heightOf,
      budget,
    });

    expect(constrained).toBeNull();
  });
});
