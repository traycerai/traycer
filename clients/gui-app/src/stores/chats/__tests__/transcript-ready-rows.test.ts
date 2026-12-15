import { describe, expect, it } from "vitest";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { TRANSCRIPT_RANGE_MAX_BYTES } from "@traycer/protocol/persistence/chat-transcript/read-range";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";
import { courierHidesUnloadedRow } from "@/components/courier/courier-transcript-projection";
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
  type OldHistoryFold,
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
  evictTranscriptWindowToBudget,
  planTranscriptHydration,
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

function ordinalsRange(
  fromOrdinal: number,
  toOrdinal: number,
): readonly number[] {
  const ordinals: number[] = [];
  for (let ordinal = fromOrdinal; ordinal < toOrdinal; ordinal += 1) {
    ordinals.push(ordinal);
  }
  return ordinals;
}

function userMessage(
  messageId: string,
  text: string,
  timestamp: number,
): Message {
  return messageSchema.parse({
    role: "user",
    messageId,
    sender: { type: "user", userId: "u-1" },
    message: { kind: "user", content: { type: "text", text } },
    timestamp,
    sessionAnchor: null,
  });
}

function agentSentEntry(messageId: string): RowSkeletonEntry {
  const record = messageSchema.parse({
    role: "user",
    messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: "Other bot",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    message: {
      kind: "agent",
      content: { type: "text", text: "status?" },
      fromAgentId: "agent-1",
      senderTitle: null,
      senderHarnessId: null,
      reply: { expectsReply: false },
    },
    timestamp: 1000,
    sessionAnchor: null,
  });
  const [entry] = buildRowSkeleton(
    { messages: [record], events: [], activeTurnId: null, chatId: "chat-1" },
    () => "status?",
    null,
  );
  return entry;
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
  readonly oldHistory: OldHistoryFold | null;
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
    oldHistory: input.oldHistory,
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
  readonly scannedOrdinals: readonly number[];
  readonly pendingOrdinals: readonly number[];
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
    scannedOrdinals: stretch.scannedOrdinals,
    pendingOrdinals: stretch.pendingOrdinals,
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
      oldHistory: null,
    });

    const ready = transcriptReadyStretches({
      rows,
      view: SHOW_ALL_VIEW,
      rowCount,
    });

    expect(ready.floorOrdinal).toBe(0);
    expect(ready.undecidedOrdinals).toEqual([]);
    expect(ready.stretches.map(summarizeStretch)).toEqual([
      {
        rows: hydratedRange(0, rowCount),
        loadingAbove: null,
        loadingBelow: null,
        scannedOrdinals: [],
        pendingOrdinals: [],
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
      oldHistory: null,
    });

    const ready = transcriptReadyStretches({
      rows,
      view: SHOW_ALL_VIEW,
      rowCount,
    });

    expect(ready.undecidedOrdinals).toEqual([5]);
    expect(ready.stretches.map(summarizeStretch)).toEqual([
      {
        rows: hydratedRange(0, 5),
        loadingAbove: null,
        loadingBelow: 5,
        scannedOrdinals: [],
        pendingOrdinals: [],
      },
      {
        rows: hydratedRange(6, rowCount),
        loadingAbove: 5,
        loadingBelow: null,
        scannedOrdinals: [],
        pendingOrdinals: [],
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
      oldHistory: null,
    });

    const ready = transcriptReadyStretches({
      rows,
      view: SHOW_ALL_VIEW,
      rowCount,
    });

    expect(ready.undecidedOrdinals).toEqual(ordinalsRange(10, 20));
    expect(ready.stretches.map(summarizeStretch)).toEqual([
      {
        rows: hydratedRange(0, 10),
        loadingAbove: null,
        loadingBelow: 10,
        scannedOrdinals: [],
        pendingOrdinals: [],
      },
      {
        rows: hydratedRange(20, rowCount),
        loadingAbove: 19,
        loadingBelow: null,
        scannedOrdinals: [],
        pendingOrdinals: [],
      },
    ]);

    const endStretch = ready.stretches[1];
    const edges = readyStretchEdges(
      window,
      ready,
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
        drawnBoundary: 59,
      },
      pending: null,
    });

    const demand = readyStretchDemand({
      edges,
      visible: { fromOrdinal: 20, toOrdinal: 30 },
      atTop: true,
      atBottom: false,
    });

    expect(demand).toEqual({ fromOrdinal: 0, toOrdinal: 30 });
  });

  it("leaves out withheld, unavailable, index-hidden, and skipped ordinals without cutting, recording only scanned rows", () => {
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
      oldHistory: null,
    });
    const view: TranscriptReadyView = {
      withheldRowIds: new Set([rowId(1)]),
      hidesIndexedRow: (entry) => entry.rowId === rowId(3),
    };

    const ready = transcriptReadyStretches({ rows, view, rowCount });

    expect(ready.undecidedOrdinals).toEqual([]);
    expect(ready.stretches.map(summarizeStretch)).toEqual([
      {
        rows: [...hydratedRange(0, 1), ...hydratedRange(5, rowCount - 1)],
        loadingAbove: null,
        loadingBelow: null,
        scannedOrdinals: [1, 4, rowCount - 1],
        pendingOrdinals: [],
      },
    ]);
  });

  it("records an unloaded row inside the live edge as pending without cutting or counting it as scanned", () => {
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
      oldHistory: null,
    });

    const ready = transcriptReadyStretches({
      rows,
      view: SHOW_ALL_VIEW,
      rowCount,
    });

    expect(ready.undecidedOrdinals).toEqual([liveEdgeStart]);
    expect(ready.stretches.map(summarizeStretch)).toEqual([
      {
        rows: [
          ...hydratedRange(0, liveEdgeStart),
          ...hydratedRange(liveEdgeStart + 1, rowCount),
        ],
        loadingAbove: null,
        loadingBelow: null,
        scannedOrdinals: [],
        pendingOrdinals: [liveEdgeStart],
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
      oldHistory: null,
    });
    const foldRow: TranscriptListRow = {
      kind: "fold",
      key: OLD_HISTORY_FOLD_KEY,
      ordinal: null,
      open: true,
      ordinalEnd: 4,
      messageCount: 4,
    };

    const ready = transcriptReadyStretches({
      rows: [foldRow, ...baseRows],
      view: SHOW_ALL_VIEW,
      rowCount,
    });

    expect(ready.floorOrdinal).toBe(4);
    expect(ready.undecidedOrdinals).toEqual([5]);
    expect(ready.stretches.map(summarizeStretch)).toEqual([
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
        scannedOrdinals: [],
        pendingOrdinals: [],
      },
      {
        rows: hydratedRange(6, rowCount),
        loadingAbove: 5,
        loadingBelow: null,
        scannedOrdinals: [],
        pendingOrdinals: [],
      },
    ]);
  });

  it("treats a carried agent-sent placeholder as undecided and cuts, while an indexed one is omitted", () => {
    const rowCount = EAGER_TAIL_ROW_COUNT + 5;
    const spans = [span(0, [rowId(0)]), span(2, idsRange(2, rowCount))];
    const rendered = [rowId(0), ...idsRange(2, rowCount)].map((id) =>
      model(id),
    );
    const agentEntry = agentSentEntry(rowId(1));
    const baseSkeleton = buildSkeleton(rowCount, new Map());
    const view: TranscriptReadyView = {
      withheldRowIds: new Set(),
      hidesIndexedRow: courierHidesUnloadedRow,
    };

    const carriedWindow = windowOf({
      rowCount,
      spans,
      skeleton: baseSkeleton.map((entry, ordinal) =>
        ordinal === 1 ? undefined : entry,
      ),
      carriedSkeleton: [undefined, agentEntry],
      skeletonComplete: false,
      invalidated: false,
    });
    const carriedRows = transcriptListRows({
      window: carriedWindow,
      rendered,
      splitLongTurns: false,
      oldHistory: null,
    });
    const carriedReady = transcriptReadyStretches({
      rows: carriedRows,
      view,
      rowCount,
    });

    expect(carriedReady.undecidedOrdinals).toEqual([1]);
    expect(carriedReady.stretches.map(summarizeStretch)).toEqual([
      {
        rows: hydratedRange(0, 1),
        loadingAbove: null,
        loadingBelow: 1,
        scannedOrdinals: [],
        pendingOrdinals: [],
      },
      {
        rows: hydratedRange(2, rowCount),
        loadingAbove: 1,
        loadingBelow: null,
        scannedOrdinals: [],
        pendingOrdinals: [],
      },
    ]);

    const indexedWindow = windowOf({
      rowCount,
      spans,
      skeleton: baseSkeleton.map((entry, ordinal) =>
        ordinal === 1 ? agentEntry : entry,
      ),
      skeletonComplete: true,
      invalidated: false,
    });
    const indexedRows = transcriptListRows({
      window: indexedWindow,
      rendered,
      splitLongTurns: false,
      oldHistory: null,
    });
    const indexedReady = transcriptReadyStretches({
      rows: indexedRows,
      view,
      rowCount,
    });

    expect(indexedReady.undecidedOrdinals).toEqual([]);
    expect(indexedReady.stretches.map(summarizeStretch)).toEqual([
      {
        rows: [...hydratedRange(0, 1), ...hydratedRange(2, rowCount)],
        loadingAbove: null,
        loadingBelow: null,
        scannedOrdinals: [],
        pendingOrdinals: [],
      },
    ]);
  });

  it("handles 50,000 mostly cold rows in linear time with one stretch", () => {
    const rowCount = 50_000;
    const heldFrom = rowCount - 10;
    const window = windowOf({
      rowCount,
      spans: [span(heldFrom, idsRange(heldFrom, rowCount))],
      skeleton: [],
      skeletonComplete: false,
      invalidated: false,
    });
    const rows = transcriptListRows({
      window,
      rendered: idsRange(heldFrom, rowCount).map((id) => model(id)),
      splitLongTurns: false,
      oldHistory: null,
    });

    const startedAt = performance.now();
    const ready = transcriptReadyStretches({
      rows,
      view: SHOW_ALL_VIEW,
      rowCount,
    });
    const elapsedMs = performance.now() - startedAt;

    expect(elapsedMs).toBeLessThan(1000);
    expect(ready.undecidedOrdinals).toHaveLength(heldFrom);
    expect(ready.stretches).toHaveLength(1);
    expect(summarizeStretch(ready.stretches[0])).toEqual({
      rows: hydratedRange(heldFrom, rowCount),
      loadingAbove: rowCount - EAGER_TAIL_ROW_COUNT - 1,
      loadingBelow: null,
      scannedOrdinals: [],
      pendingOrdinals: ordinalsRange(rowCount - EAGER_TAIL_ROW_COUNT, heldFrom),
    });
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
    oldHistory: null,
  });
  const ready = transcriptReadyStretches({
    rows,
    view: SHOW_ALL_VIEW,
    rowCount,
  });

  it("picks the last stretch when anchor is null", () => {
    expect(pickTranscriptReadyStretch(ready, null)).toEqual({
      kind: "stretch",
      stretch: ready.stretches[2],
    });
  });

  it("picks the stretch holding a loaded anchor row", () => {
    expect(
      pickTranscriptReadyStretch(ready, {
        rowId: rowId(2),
        waitWhileCold: true,
        ordinal: 2,
        indexComplete: true,
      }),
    ).toEqual({
      kind: "stretch",
      stretch: ready.stretches[0],
    });
  });

  it("returns waiting for an index-named cold row when waitWhileCold is true", () => {
    expect(
      pickTranscriptReadyStretch(ready, {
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
      pickTranscriptReadyStretch(ready, {
        rowId: rowId(7),
        waitWhileCold: false,
        ordinal: 7,
        indexComplete: true,
      }),
    ).toEqual({
      kind: "stretch",
      stretch: ready.stretches[0],
    });
  });

  it("returns waiting with null ordinal when ordinal is null and the index is incomplete", () => {
    expect(
      pickTranscriptReadyStretch(ready, {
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

  it("waits on a cold live row, demands pending tail ordinals, and plans a fetch even when the held tail row is withheld", () => {
    const { window: drawnWindow, rows: drawnRows } = buildList({
      rowCount: 3,
      spans: [span(2, [rowId(2)])],
      byteLengths: new Map(),
      omittedRenderedIds: new Set(),
      unavailableOrdinals: [],
      oldHistory: null,
    });
    const drawnReady = transcriptReadyStretches({
      rows: drawnRows,
      view: SHOW_ALL_VIEW,
      rowCount: 3,
    });

    expect(
      pickTranscriptReadyStretch(drawnReady, {
        rowId: rowId(1),
        waitWhileCold: true,
        ordinal: 1,
        indexComplete: true,
      }),
    ).toEqual({ kind: "waiting", ordinal: 1 });

    const endStretch = drawnReady.stretches[0];
    expect(summarizeStretch(endStretch)).toEqual({
      rows: hydratedRange(2, 3),
      loadingAbove: null,
      loadingBelow: null,
      scannedOrdinals: [],
      pendingOrdinals: [0, 1],
    });

    const drawnEdges = readyStretchEdges(
      drawnWindow,
      drawnReady,
      endStretch,
      NO_READY_EDGE_ALLOWANCE,
    );
    expect(drawnEdges).toEqual({
      above: {
        state: "none",
        page: null,
        hiddenRun: { fromOrdinal: 0, toOrdinal: 2 },
        drawnBoundary: 2,
      },
      below: {
        state: "none",
        page: null,
        hiddenRun: null,
        drawnBoundary: 2,
      },
      pending: { fromOrdinal: 0, toOrdinal: 2 },
    });

    const drawnDemand = readyStretchDemand({
      edges: drawnEdges,
      visible: { fromOrdinal: 2, toOrdinal: 3 },
      atTop: false,
      atBottom: true,
    });
    expect(drawnDemand).toEqual({ fromOrdinal: 0, toOrdinal: 3 });
    expect(planTranscriptHydration(drawnWindow, drawnDemand, [])).toEqual({
      fromOrdinal: 0,
      toOrdinal: 2,
    });

    const { window: withheldWindow, rows: withheldRows } = buildList({
      rowCount: 3,
      spans: [span(2, [rowId(2)])],
      byteLengths: new Map(),
      omittedRenderedIds: new Set([rowId(2)]),
      unavailableOrdinals: [],
      oldHistory: null,
    });
    const withheldReady = transcriptReadyStretches({
      rows: withheldRows,
      view: SHOW_ALL_VIEW,
      rowCount: 3,
    });
    expect(summarizeStretch(withheldReady.stretches[0])).toEqual({
      rows: [],
      loadingAbove: null,
      loadingBelow: null,
      scannedOrdinals: [2],
      pendingOrdinals: [0, 1],
    });

    const withheldEdges = readyStretchEdges(
      withheldWindow,
      withheldReady,
      withheldReady.stretches[0],
      NO_READY_EDGE_ALLOWANCE,
    );
    const withheldDemand = readyStretchDemand({
      edges: withheldEdges,
      visible: null,
      atTop: true,
      atBottom: true,
    });
    expect(withheldDemand).toEqual({ fromOrdinal: 0, toOrdinal: 3 });
    expect(planTranscriptHydration(withheldWindow, withheldDemand, [])).toEqual(
      { fromOrdinal: 0, toOrdinal: 2 },
    );
  });

  it("stops waiting when a saved row between cuts transitions from cold to unavailable or withheld", () => {
    const totalRows = 30;
    const anchor = {
      rowId: rowId(3),
      waitWhileCold: true,
      ordinal: 3,
      indexComplete: true,
    };

    const { rows: coldRows } = buildList({
      rowCount: totalRows,
      spans: [span(0, [rowId(0)]), span(29, [rowId(29)])],
      byteLengths: new Map(),
      omittedRenderedIds: new Set(),
      unavailableOrdinals: [],
      oldHistory: null,
    });
    const coldReady = transcriptReadyStretches({
      rows: coldRows,
      view: SHOW_ALL_VIEW,
      rowCount: totalRows,
    });
    expect(pickTranscriptReadyStretch(coldReady, anchor)).toEqual({
      kind: "waiting",
      ordinal: 3,
    });

    const { rows: unavailableRows } = buildList({
      rowCount: totalRows,
      spans: [span(0, [rowId(0)]), span(29, [rowId(29)])],
      byteLengths: new Map(),
      omittedRenderedIds: new Set(),
      unavailableOrdinals: [3],
      oldHistory: null,
    });
    const unavailableReady = transcriptReadyStretches({
      rows: unavailableRows,
      view: SHOW_ALL_VIEW,
      rowCount: totalRows,
    });
    expect(pickTranscriptReadyStretch(unavailableReady, anchor)).toEqual({
      kind: "stretch",
      stretch: unavailableReady.stretches[0],
    });

    const { rows: withheldRows } = buildList({
      rowCount: totalRows,
      spans: [span(0, [rowId(0)]), span(3, [rowId(3)]), span(29, [rowId(29)])],
      byteLengths: new Map(),
      omittedRenderedIds: new Set([rowId(3)]),
      unavailableOrdinals: [],
      oldHistory: null,
    });
    const withheldReady = transcriptReadyStretches({
      rows: withheldRows,
      view: SHOW_ALL_VIEW,
      rowCount: totalRows,
    });
    expect(pickTranscriptReadyStretch(withheldReady, anchor)).toEqual({
      kind: "stretch",
      stretch: withheldReady.stretches[0],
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
      oldHistory: null,
    });
    const ready = transcriptReadyStretches({
      rows,
      view: SHOW_ALL_VIEW,
      rowCount,
    });

    expect(
      readyStretchEdges(
        window,
        ready,
        ready.stretches[0],
        NO_READY_EDGE_ALLOWANCE,
      ),
    ).toEqual({
      above: {
        state: "none",
        page: null,
        hiddenRun: null,
        drawnBoundary: 0,
      },
      below: {
        state: "loading",
        page: { fromOrdinal: 3, toOrdinal: 5 },
        hiddenRun: null,
        drawnBoundary: 2,
      },
      pending: null,
    });

    expect(
      readyStretchEdges(
        window,
        ready,
        ready.stretches[1],
        NO_READY_EDGE_ALLOWANCE,
      ),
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
        drawnBoundary: rowCount - 1,
      },
      pending: null,
    });
  });

  it("counts only scanned bytes toward pause, ignores index-hidden bytes, and resumes only for a grant at the drawn boundary", () => {
    const rowCount = 22;
    const oneMiBEach = new Map(
      ordinalsRange(1, 21).map((ordinal) => [
        ordinal,
        TRANSCRIPT_RANGE_MAX_BYTES,
      ]),
    );

    const { window: indexHiddenWindow, rows: indexHiddenRows } = buildList({
      rowCount,
      spans: [span(21, [rowId(21)])],
      byteLengths: oneMiBEach,
      omittedRenderedIds: new Set(),
      unavailableOrdinals: [],
      oldHistory: null,
    });
    const indexHiddenView: TranscriptReadyView = {
      withheldRowIds: new Set(),
      hidesIndexedRow: (entry) =>
        entry.rowId !== rowId(0) && entry.rowId !== rowId(21),
    };
    const indexHiddenReady = transcriptReadyStretches({
      rows: indexHiddenRows,
      view: indexHiddenView,
      rowCount,
    });

    expect(
      readyStretchEdges(
        indexHiddenWindow,
        indexHiddenReady,
        indexHiddenReady.stretches[0],
        NO_READY_EDGE_ALLOWANCE,
      ),
    ).toEqual({
      above: {
        state: "loading",
        page: { fromOrdinal: 0, toOrdinal: 1 },
        hiddenRun: { fromOrdinal: 1, toOrdinal: 21 },
        drawnBoundary: 21,
      },
      below: {
        state: "none",
        page: null,
        hiddenRun: null,
        drawnBoundary: 21,
      },
      pending: null,
    });

    // 10 MiB of loaded+withheld (scanned) rows plus 10 MiB of index-hidden rows
    // crosses the 8 MiB threshold, and one 8 MiB grant (16 MiB total) resumes it
    // only because the index-hidden rows are not counted as scanned bytes.
    const { window: scannedWindow, rows: scannedRows } = buildList({
      rowCount,
      spans: [span(1, idsRange(1, 11)), span(21, [rowId(21)])],
      byteLengths: oneMiBEach,
      omittedRenderedIds: new Set(idsRange(1, 11)),
      unavailableOrdinals: [],
      oldHistory: null,
    });
    const mixedView: TranscriptReadyView = {
      withheldRowIds: new Set(),
      hidesIndexedRow: (entry) => idsRange(11, 21).includes(entry.rowId),
    };
    const scannedReady = transcriptReadyStretches({
      rows: scannedRows,
      view: mixedView,
      rowCount,
    });
    const [scannedStretch] = scannedReady.stretches;

    const paused = {
      above: {
        state: "paused",
        page: null,
        hiddenRun: { fromOrdinal: 1, toOrdinal: 21 },
        drawnBoundary: 21,
      },
      below: {
        state: "none",
        page: null,
        hiddenRun: null,
        drawnBoundary: 21,
      },
      pending: null,
    };

    expect(
      readyStretchEdges(
        scannedWindow,
        scannedReady,
        scannedStretch,
        NO_READY_EDGE_ALLOWANCE,
      ),
    ).toEqual(paused);

    expect(
      readyStretchEdges(scannedWindow, scannedReady, scannedStretch, {
        above: { at: 21, bytes: READY_EDGE_HIDDEN_SCAN_BYTES },
        below: { at: null, bytes: 0 },
      }),
    ).toEqual({
      above: {
        state: "loading",
        page: { fromOrdinal: 0, toOrdinal: 1 },
        hiddenRun: { fromOrdinal: 1, toOrdinal: 21 },
        drawnBoundary: 21,
      },
      below: {
        state: "none",
        page: null,
        hiddenRun: null,
        drawnBoundary: 21,
      },
      pending: null,
    });

    expect(
      readyStretchEdges(scannedWindow, scannedReady, scannedStretch, {
        above: { at: 20, bytes: READY_EDGE_HIDDEN_SCAN_BYTES },
        below: { at: null, bytes: 0 },
      }),
    ).toEqual(paused);
  });

  it("keeps hiddenRun protected at the physical start so budget eviction does not drop scanned spans", () => {
    const rowCount = 25;
    const largeBody = "x".repeat(400_000);
    const spans: SpanFixture[] = [
      ...ordinalsRange(0, 24).map((ordinal) => ({
        ...span(ordinal, [rowId(ordinal)]),
        messages: [userMessage(rowId(ordinal), largeBody, ordinal + 1)],
        servedAt: ordinal + 1,
        touchedAt: ordinal + 1,
      })),
      {
        ...span(24, [rowId(24)]),
        messages: [userMessage(rowId(24), "visible", 25)],
        servedAt: 25,
        touchedAt: 25,
      },
    ];
    const { window, rows } = buildList({
      rowCount,
      spans,
      byteLengths: new Map(),
      omittedRenderedIds: new Set(idsRange(0, 24)),
      unavailableOrdinals: [],
      oldHistory: null,
    });

    const ready = transcriptReadyStretches({
      rows,
      view: SHOW_ALL_VIEW,
      rowCount,
    });
    const edges = readyStretchEdges(
      window,
      ready,
      ready.stretches[0],
      NO_READY_EDGE_ALLOWANCE,
    );

    expect(edges).toEqual({
      above: {
        state: "none",
        page: null,
        hiddenRun: { fromOrdinal: 0, toOrdinal: 24 },
        drawnBoundary: 24,
      },
      below: {
        state: "none",
        page: null,
        hiddenRun: null,
        drawnBoundary: 24,
      },
      pending: null,
    });

    const demand = readyStretchDemand({
      edges,
      visible: { fromOrdinal: 24, toOrdinal: 25 },
      atTop: true,
      atBottom: true,
    });
    expect(demand).toEqual({ fromOrdinal: 0, toOrdinal: 25 });

    const protectedWindow = evictTranscriptWindowToBudget(
      window,
      READY_EDGE_HIDDEN_SCAN_BYTES,
      demand,
      [],
    );
    expect(protectedWindow.spans.map((held) => held.fromOrdinal)).toEqual(
      ordinalsRange(0, 25),
    );

    const unprotectedWindow = evictTranscriptWindowToBudget(
      window,
      READY_EDGE_HIDDEN_SCAN_BYTES,
      { fromOrdinal: 24, toOrdinal: 25 },
      [],
    );
    expect(unprotectedWindow.spans.length).toBeLessThan(window.spans.length);
  });

  it("stops edge pages and hidden runs at a closed fold's ordinalEnd", () => {
    const rowCount = 50;
    const foldBefore = 2500;
    const skeleton = ordinalsRange(0, rowCount).map((ordinal) => ({
      ...skeletonEntry(rowId(ordinal)),
      createdAt: ordinal * 100,
    }));
    const window = windowOf({
      rowCount,
      spans: [span(26, idsRange(26, rowCount))],
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    });
    const rendered = idsRange(27, rowCount).map((id, index) => ({
      ...model(id),
      createdAt: (27 + index) * 100,
    }));
    const rows = transcriptListRows({
      window,
      rendered,
      splitLongTurns: false,
      oldHistory: { cut: { kind: "fold", before: foldBefore }, open: false },
    });

    const ready = transcriptReadyStretches({
      rows,
      view: SHOW_ALL_VIEW,
      rowCount,
    });

    expect(ready.floorOrdinal).toBe(25);
    expect(ready.stretches).toHaveLength(2);

    const foldEdges = readyStretchEdges(
      window,
      ready,
      ready.stretches[0],
      NO_READY_EDGE_ALLOWANCE,
    );
    expect(foldEdges.below.hiddenRun).toBeNull();

    const endEdges = readyStretchEdges(
      window,
      ready,
      ready.stretches[1],
      NO_READY_EDGE_ALLOWANCE,
    );
    expect(endEdges).toEqual({
      above: {
        state: "loading",
        page: { fromOrdinal: 25, toOrdinal: 26 },
        hiddenRun: { fromOrdinal: 26, toOrdinal: 27 },
        drawnBoundary: 27,
      },
      below: {
        state: "none",
        page: null,
        hiddenRun: null,
        drawnBoundary: 49,
      },
      pending: null,
    });
  });

  it("fits 20 undescribed rows into a single page without rounding past TRANSCRIPT_RANGE_MAX_BYTES", () => {
    const rowCount = 55;
    const window = windowOf({
      rowCount,
      spans: [span(35, idsRange(35, rowCount))],
      skeleton: [],
      skeletonComplete: false,
      invalidated: false,
    });
    const rows = transcriptListRows({
      window,
      rendered: idsRange(35, rowCount).map((id) => model(id)),
      splitLongTurns: false,
      oldHistory: null,
    });
    const ready = transcriptReadyStretches({
      rows,
      view: SHOW_ALL_VIEW,
      rowCount,
    });

    expect(ready.stretches).toHaveLength(1);
    expect(ready.stretches[0].loadingAbove).toBe(34);

    const edges = readyStretchEdges(
      window,
      ready,
      ready.stretches[0],
      NO_READY_EDGE_ALLOWANCE,
    );
    expect(edges).toEqual({
      above: {
        state: "loading",
        page: { fromOrdinal: 15, toOrdinal: 35 },
        hiddenRun: null,
        drawnBoundary: 35,
      },
      below: {
        state: "none",
        page: null,
        hiddenRun: null,
        drawnBoundary: 54,
      },
      pending: null,
    });
  });

  it("reports null below.hiddenRun and does not demand trailing hidden rows when a stretch reaches the end", () => {
    const rowCount = 10;
    const { window, rows } = buildList({
      rowCount,
      spans: [span(0, idsRange(0, rowCount))],
      byteLengths: new Map(),
      omittedRenderedIds: new Set(idsRange(8, rowCount)),
      unavailableOrdinals: [],
      oldHistory: null,
    });
    const ready = transcriptReadyStretches({
      rows,
      view: SHOW_ALL_VIEW,
      rowCount,
    });
    const edges = readyStretchEdges(
      window,
      ready,
      ready.stretches[0],
      NO_READY_EDGE_ALLOWANCE,
    );

    expect(edges.below).toEqual({
      state: "none",
      page: null,
      hiddenRun: null,
      drawnBoundary: 7,
    });

    expect(
      readyStretchDemand({
        edges,
        visible: { fromOrdinal: 5, toOrdinal: 8 },
        atTop: false,
        atBottom: true,
      }),
    ).toEqual({ fromOrdinal: 5, toOrdinal: 8 });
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
    oldHistory: null,
  });
  const ready = transcriptReadyStretches({
    rows,
    view: SHOW_ALL_VIEW,
    rowCount,
  });
  const edges = readyStretchEdges(
    window,
    ready,
    ready.stretches[1],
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
