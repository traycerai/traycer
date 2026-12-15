import { describe, expect, it } from "vitest";
import { TRANSCRIPT_RANGE_MAX_BYTES } from "@traycer/protocol/persistence/chat-transcript/read-range";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  model,
  skeletonEntry,
  span,
  windowOf,
  type SpanFixture,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  OLD_HISTORY_FOLD_KEY,
  transcriptListRows,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import {
  NO_READY_EDGE_ALLOWANCE,
  READY_EDGE_HIDDEN_SCAN_BYTES,
  pickTranscriptReadyStretch,
  readyStretchDemand,
  readyStretchEdges,
  transcriptReadyStretches,
  type TranscriptReadyStretch,
  type TranscriptReadyView,
} from "@/stores/chats/transcript-ready-rows";
import {
  EAGER_TAIL_ROW_COUNT,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

const SHOW_ALL_VIEW: TranscriptReadyView = {
  withheldRowIds: new Set(),
  hidesIndexedRow: () => false,
};

function rowId(ordinal: number): string {
  return `r-${ordinal}`;
}

function idsRange(fromOrdinal: number, toOrdinal: number): readonly string[] {
  const ids: string[] = [];
  for (let ordinal = fromOrdinal; ordinal < toOrdinal; ordinal += 1) {
    ids.push(rowId(ordinal));
  }
  return ids;
}

function buildSkeleton(
  rowCount: number,
  byteLengths: ReadonlyMap<number, number>,
): readonly RowSkeletonEntry[] {
  const entries: RowSkeletonEntry[] = [];
  for (let ordinal = 0; ordinal < rowCount; ordinal += 1) {
    const base = skeletonEntry(rowId(ordinal));
    const byteLength = byteLengths.get(ordinal);
    entries.push(byteLength === undefined ? base : { ...base, byteLength });
  }
  return entries;
}

function buildList(input: {
  readonly rowCount: number;
  readonly spans: readonly SpanFixture[];
  readonly byteLengths: ReadonlyMap<number, number>;
  readonly omittedRenderedIds: ReadonlySet<string>;
  readonly unavailableOrdinals: readonly number[];
}): {
  readonly window: TranscriptWindow;
  readonly rows: readonly TranscriptListRow[];
} {
  const baseWindow = windowOf({
    rowCount: input.rowCount,
    spans: input.spans,
    skeleton: buildSkeleton(input.rowCount, input.byteLengths),
    skeletonComplete: true,
    invalidated: false,
  });
  const window: TranscriptWindow = {
    ...baseWindow,
    unavailableRowOrdinals: [...input.unavailableOrdinals],
    unavailableRowIds: input.unavailableOrdinals.map((ordinal) =>
      rowId(ordinal),
    ),
  };
  const renderedIds = input.spans
    .flatMap((held) => held.rowIds)
    .filter((id) => !input.omittedRenderedIds.has(id));
  const rows = transcriptListRows({
    window,
    rendered: renderedIds.map((id) => model(id)),
    splitLongTurns: false,
    oldHistory: null,
  });
  return { window, rows };
}

interface StretchSummary {
  readonly rows: readonly {
    readonly kind: TranscriptListRow["kind"];
    readonly key: string;
    readonly ordinal: number | null;
  }[];
  readonly loadingAbove: number | null;
  readonly loadingBelow: number | null;
  readonly omittedOrdinals: readonly number[];
}

function summarizeStretch(stretch: TranscriptReadyStretch): StretchSummary {
  return {
    rows: stretch.rows.map((row) => ({
      kind: row.kind,
      key: row.key,
      ordinal: row.ordinal,
    })),
    loadingAbove: stretch.loadingAbove,
    loadingBelow: stretch.loadingBelow,
    omittedOrdinals: stretch.omittedOrdinals,
  };
}

function hydratedRange(
  fromOrdinal: number,
  toOrdinal: number,
): readonly {
  readonly kind: "hydrated";
  readonly key: string;
  readonly ordinal: number;
}[] {
  const items: {
    readonly kind: "hydrated";
    readonly key: string;
    readonly ordinal: number;
  }[] = [];
  for (let ordinal = fromOrdinal; ordinal < toOrdinal; ordinal += 1) {
    items.push({ kind: "hydrated", key: rowId(ordinal), ordinal });
  }
  return items;
}

describe("transcriptReadyStretches", () => {
  it("returns one stretch with all rows and null edges when every row is loaded", () => {
    const rowCount = 4;
    const { rows } = buildList({
      rowCount,
      spans: [span(0, idsRange(0, rowCount))],
      byteLengths: new Map(),
      omittedRenderedIds: new Set(),
      unavailableOrdinals: [],
    });

    const stretches = transcriptReadyStretches({
      rows,
      view: SHOW_ALL_VIEW,
      rowCount,
    });

    expect(stretches.map(summarizeStretch)).toEqual([
      {
        rows: hydratedRange(0, rowCount),
        loadingAbove: null,
        loadingBelow: null,
        omittedOrdinals: [],
      },
    ]);
  });

  it("cuts into two stretches at an unloaded middle row outside the live edge without emitting placeholders", () => {
    const rowCount = EAGER_TAIL_ROW_COUNT + 10;
    const { rows } = buildList({
      rowCount,
      spans: [span(0, idsRange(0, 5)), span(6, idsRange(6, rowCount))],
      byteLengths: new Map(),
      omittedRenderedIds: new Set(),
      unavailableOrdinals: [],
    });

    const stretches = transcriptReadyStretches({
      rows,
      view: SHOW_ALL_VIEW,
      rowCount,
    });

    expect(stretches.map(summarizeStretch)).toEqual([
      {
        rows: hydratedRange(0, 5),
        loadingAbove: null,
        loadingBelow: 5,
        omittedOrdinals: [],
      },
      {
        rows: hydratedRange(6, rowCount),
        loadingAbove: 5,
        loadingBelow: null,
        omittedOrdinals: [],
      },
    ]);
  });

  it("cuts at an evicted middle span and demands reloading the evicted rows from the end stretch", () => {
    const rowCount = 60;
    const { window, rows } = buildList({
      rowCount,
      spans: [span(0, idsRange(0, 10)), span(20, idsRange(20, rowCount))],
      byteLengths: new Map(),
      omittedRenderedIds: new Set(),
      unavailableOrdinals: [],
    });

    const stretches = transcriptReadyStretches({
      rows,
      view: SHOW_ALL_VIEW,
      rowCount,
    });

    expect(stretches.map(summarizeStretch)).toEqual([
      {
        rows: hydratedRange(0, 10),
        loadingAbove: null,
        loadingBelow: 10,
        omittedOrdinals: [],
      },
      {
        rows: hydratedRange(20, rowCount),
        loadingAbove: 19,
        loadingBelow: null,
        omittedOrdinals: [],
      },
    ]);

    const endStretch = stretches[1];
    const edges = readyStretchEdges(
      window,
      endStretch,
      NO_READY_EDGE_ALLOWANCE,
    );

    expect(edges).toEqual({
      above: {
        state: "loading",
        page: { fromOrdinal: 0, toOrdinal: 20 },
        hiddenRun: null,
        drawnBoundary: 20,
      },
      below: {
        state: "none",
        page: null,
        hiddenRun: null,
        drawnBoundary: null,
      },
    });

    const demand = readyStretchDemand({
      edges,
      visible: { fromOrdinal: 20, toOrdinal: 30 },
      atTop: true,
      atBottom: false,
    });

    expect(demand).toEqual({ fromOrdinal: 0, toOrdinal: 30 });
  });

  it("omits withheld, unavailable, index-hidden, and skipped ordinals without cutting", () => {
    const rowCount = EAGER_TAIL_ROW_COUNT + 10;
    const { rows } = buildList({
      rowCount,
      spans: [
        span(0, [rowId(0)]),
        span(4, [rowId(4)]),
        span(5, idsRange(5, rowCount)),
      ],
      byteLengths: new Map(),
      omittedRenderedIds: new Set([rowId(4), rowId(rowCount - 1)]),
      unavailableOrdinals: [2],
    });
    const view: TranscriptReadyView = {
      withheldRowIds: new Set([rowId(1)]),
      hidesIndexedRow: (entry) => entry.rowId === rowId(3),
    };

    const stretches = transcriptReadyStretches({ rows, view, rowCount });

    expect(stretches.map(summarizeStretch)).toEqual([
      {
        rows: [...hydratedRange(0, 1), ...hydratedRange(5, rowCount - 1)],
        loadingAbove: null,
        loadingBelow: null,
        omittedOrdinals: [1, 2, 3, 4, rowCount - 1],
      },
    ]);
  });

  it("does not cut or omit an unloaded row inside the live edge", () => {
    const rowCount = EAGER_TAIL_ROW_COUNT + 5;
    const liveEdgeStart = rowCount - EAGER_TAIL_ROW_COUNT;
    const { rows } = buildList({
      rowCount,
      spans: [
        span(0, idsRange(0, liveEdgeStart)),
        span(liveEdgeStart + 1, idsRange(liveEdgeStart + 1, rowCount)),
      ],
      byteLengths: new Map(),
      omittedRenderedIds: new Set(),
      unavailableOrdinals: [],
    });

    const stretches = transcriptReadyStretches({
      rows,
      view: SHOW_ALL_VIEW,
      rowCount,
    });

    expect(stretches.map(summarizeStretch)).toEqual([
      {
        rows: [
          ...hydratedRange(0, liveEdgeStart),
          ...hydratedRange(liveEdgeStart + 1, rowCount),
        ],
        loadingAbove: null,
        loadingBelow: null,
        omittedOrdinals: [],
      },
    ]);
  });

  it("keeps placeholders below a leading fold row's ordinalEnd without cutting", () => {
    const rowCount = EAGER_TAIL_ROW_COUNT + 10;
    const { rows: baseRows } = buildList({
      rowCount,
      spans: [
        span(0, [rowId(0)]),
        span(3, [rowId(3), rowId(4)]),
        span(6, idsRange(6, rowCount)),
      ],
      byteLengths: new Map(),
      omittedRenderedIds: new Set(),
      unavailableOrdinals: [],
    });
    const foldRow: TranscriptListRow = {
      kind: "fold",
      key: OLD_HISTORY_FOLD_KEY,
      ordinal: null,
      open: true,
      ordinalEnd: 4,
      messageCount: 4,
    };

    const stretches = transcriptReadyStretches({
      rows: [foldRow, ...baseRows],
      view: SHOW_ALL_VIEW,
      rowCount,
    });

    expect(stretches.map(summarizeStretch)).toEqual([
      {
        rows: [
          { kind: "fold", key: OLD_HISTORY_FOLD_KEY, ordinal: null },
          { kind: "hydrated", key: rowId(0), ordinal: 0 },
          { kind: "placeholder", key: rowId(1), ordinal: 1 },
          { kind: "placeholder", key: rowId(2), ordinal: 2 },
          { kind: "hydrated", key: rowId(3), ordinal: 3 },
          { kind: "hydrated", key: rowId(4), ordinal: 4 },
        ],
        loadingAbove: null,
        loadingBelow: 5,
        omittedOrdinals: [],
      },
      {
        rows: hydratedRange(6, rowCount),
        loadingAbove: 5,
        loadingBelow: null,
        omittedOrdinals: [],
      },
    ]);
  });
});

describe("pickTranscriptReadyStretch", () => {
  const rowCount = EAGER_TAIL_ROW_COUNT + 30;
  const { rows } = buildList({
    rowCount,
    spans: [
      span(0, idsRange(0, 5)),
      span(15, idsRange(15, 20)),
      span(30, idsRange(30, rowCount)),
    ],
    byteLengths: new Map(),
    omittedRenderedIds: new Set(),
    unavailableOrdinals: [],
  });
  const stretches = transcriptReadyStretches({
    rows,
    view: SHOW_ALL_VIEW,
    rowCount,
  });

  it("picks the last stretch when anchor is null", () => {
    expect(pickTranscriptReadyStretch(stretches, null)).toEqual({
      kind: "stretch",
      stretch: stretches[2],
    });
  });

  it("picks the stretch holding a loaded anchor row", () => {
    expect(
      pickTranscriptReadyStretch(stretches, {
        rowId: rowId(2),
        waitWhileCold: true,
        ordinal: 2,
        indexComplete: true,
      }),
    ).toEqual({
      kind: "stretch",
      stretch: stretches[0],
    });
  });

  it("returns waiting for an index-named cold row when waitWhileCold is true", () => {
    expect(
      pickTranscriptReadyStretch(stretches, {
        rowId: rowId(7),
        waitWhileCold: true,
        ordinal: 7,
        indexComplete: true,
      }),
    ).toEqual({
      kind: "waiting",
      ordinal: 7,
    });
  });

  it("picks the nearest stretch for an index-named cold row when waitWhileCold is false", () => {
    expect(
      pickTranscriptReadyStretch(stretches, {
        rowId: rowId(7),
        waitWhileCold: false,
        ordinal: 7,
        indexComplete: true,
      }),
    ).toEqual({
      kind: "stretch",
      stretch: stretches[0],
    });
  });

  it("returns waiting with null ordinal when ordinal is null and the index is incomplete", () => {
    expect(
      pickTranscriptReadyStretch(stretches, {
        rowId: "r-unindexed",
        waitWhileCold: true,
        ordinal: null,
        indexComplete: false,
      }),
    ).toEqual({
      kind: "waiting",
      ordinal: null,
    });
  });
});

describe("readyStretchEdges", () => {
  it("sizes edge pages against TRANSCRIPT_RANGE_MAX_BYTES and always includes at least one row", () => {
    const rowCount = EAGER_TAIL_ROW_COUNT + 10;
    const { window, rows } = buildList({
      rowCount,
      spans: [span(0, idsRange(0, 3)), span(7, idsRange(7, rowCount))],
      byteLengths: new Map([
        [3, 400_000],
        [4, 400_000],
        [5, 400_000],
        [6, TRANSCRIPT_RANGE_MAX_BYTES + 100],
      ]),
      omittedRenderedIds: new Set(),
      unavailableOrdinals: [],
    });
    const stretches = transcriptReadyStretches({
      rows,
      view: SHOW_ALL_VIEW,
      rowCount,
    });

    expect(
      readyStretchEdges(window, stretches[0], NO_READY_EDGE_ALLOWANCE),
    ).toEqual({
      above: {
        state: "none",
        page: null,
        hiddenRun: null,
        drawnBoundary: null,
      },
      below: {
        state: "loading",
        page: { fromOrdinal: 3, toOrdinal: 5 },
        hiddenRun: null,
        drawnBoundary: 2,
      },
    });

    expect(
      readyStretchEdges(window, stretches[1], NO_READY_EDGE_ALLOWANCE),
    ).toEqual({
      above: {
        state: "loading",
        page: { fromOrdinal: 6, toOrdinal: 7 },
        hiddenRun: null,
        drawnBoundary: 7,
      },
      below: {
        state: "none",
        page: null,
        hiddenRun: null,
        drawnBoundary: null,
      },
    });
  });

  it("pauses at READY_EDGE_HIDDEN_SCAN_BYTES of hidden bytes and resumes only for a grant at the drawn boundary", () => {
    const rowCount = EAGER_TAIL_ROW_COUNT + 10;
    const halfLimit = READY_EDGE_HIDDEN_SCAN_BYTES / 2;
    const { window, rows } = buildList({
      rowCount,
      spans: [span(7, idsRange(7, rowCount))],
      byteLengths: new Map([
        [5, halfLimit],
        [6, halfLimit],
      ]),
      omittedRenderedIds: new Set(),
      unavailableOrdinals: [],
    });
    const view: TranscriptReadyView = {
      withheldRowIds: new Set(),
      hidesIndexedRow: (entry) =>
        entry.rowId === rowId(5) || entry.rowId === rowId(6),
    };
    const [stretch] = transcriptReadyStretches({ rows, view, rowCount });

    const paused = {
      above: {
        state: "paused",
        page: null,
        hiddenRun: { fromOrdinal: 5, toOrdinal: 7 },
        drawnBoundary: 7,
      },
      below: {
        state: "none",
        page: null,
        hiddenRun: null,
        drawnBoundary: null,
      },
    };

    expect(readyStretchEdges(window, stretch, NO_READY_EDGE_ALLOWANCE)).toEqual(
      paused,
    );

    expect(
      readyStretchEdges(window, stretch, {
        above: { at: 7, bytes: READY_EDGE_HIDDEN_SCAN_BYTES },
        below: { at: null, bytes: 0 },
      }),
    ).toEqual({
      above: {
        state: "loading",
        page: { fromOrdinal: 0, toOrdinal: 5 },
        hiddenRun: { fromOrdinal: 5, toOrdinal: 7 },
        drawnBoundary: 7,
      },
      below: {
        state: "none",
        page: null,
        hiddenRun: null,
        drawnBoundary: null,
      },
    });

    expect(
      readyStretchEdges(window, stretch, {
        above: { at: 8, bytes: READY_EDGE_HIDDEN_SCAN_BYTES },
        below: { at: null, bytes: 0 },
      }),
    ).toEqual(paused);
  });
});

describe("readyStretchDemand", () => {
  const rowCount = EAGER_TAIL_ROW_COUNT + 20;
  const { window, rows } = buildList({
    rowCount,
    spans: [
      span(0, idsRange(0, 3)),
      span(8, idsRange(8, 14)),
      span(18, idsRange(18, rowCount)),
    ],
    byteLengths: new Map(),
    omittedRenderedIds: new Set(),
    unavailableOrdinals: [],
  });
  const stretches = transcriptReadyStretches({
    rows,
    view: SHOW_ALL_VIEW,
    rowCount,
  });
  const edges = readyStretchEdges(
    window,
    stretches[1],
    NO_READY_EDGE_ALLOWANCE,
  );

  it("returns only the visible range when neither edge is reached", () => {
    expect(
      readyStretchDemand({
        edges,
        visible: { fromOrdinal: 9, toOrdinal: 13 },
        atTop: false,
        atBottom: false,
      }),
    ).toEqual({ fromOrdinal: 9, toOrdinal: 13 });
  });

  it("returns null when visible is null and neither edge is reached", () => {
    expect(
      readyStretchDemand({
        edges,
        visible: null,
        atTop: false,
        atBottom: false,
      }),
    ).toBeNull();
  });
});
