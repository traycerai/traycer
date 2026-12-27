import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { buildTranscriptRecordLookup } from "@traycer/protocol/persistence/chat-transcript/read-range";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { foldOutsideActivity } from "@/components/courier/courier-outside-folds";
import { PLACEHOLDER_MIN_HEIGHT_PX } from "@/components/chat/chat-transcript-placeholder-height";
import { openingScreenOrdinals } from "@/stores/chats/opening-screen";
import {
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
} from "@/stores/chats/transcript-window";
import { useFirstScreenLoaded } from "@/stores/chats/use-first-screen-loaded";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ViewOpening } from "@/stores/chats/opening-screen";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHarness,
  streamAt,
  type Harness,
  type SnapshotFrame,
} from "./chat-transcript-views-harness";
import {
  CHAT_ID,
  hostSkeleton,
  indexChanged,
  snapshot,
  type HostTranscript,
  userMessage,
} from "./held-records-host-fixture";
import { openingTextOf } from "./opening-text-frames";
import { model, skeletonEntry } from "./transcript-list-rows-fixtures";
import {
  ENG,
  outsideRow,
  priya,
} from "@/components/courier/__tests__/courier-outside-folds-support";

const ROW_COUNT = 300;
const OPEN_AT = 299;
const DAY = Date.UTC(2026, 5, 1);

function sourceMessages() {
  return Array.from({ length: ROW_COUNT }, (_unused, ordinal) => {
    const timestamp = DAY + ordinal;
    if (ordinal === 0 || ordinal === 151)
      return userMessage(`local-${String(ordinal)}`, timestamp);
    const messageId = `outside-${String(ordinal)}`;
    return outsideRow({
      ...priya(messageId, timestamp),
      place: { ...ENG, message: messageId },
    });
  });
}

function withoutOutside(entry: RowSkeletonEntry): RowSkeletonEntry {
  const ordinary = { ...entry };
  delete ordinary.outside;
  return ordinary;
}

function outsideHost(): HostTranscript {
  const messages = sourceMessages();
  const input = {
    messages,
    events: [],
    activeTurnId: null,
    chatId: CHAT_ID,
  };
  const built = buildRowSkeleton(input, () => "", null);
  const entries: RowSkeletonEntry[] = built.map(
    (entry, ordinal): RowSkeletonEntry => {
      if (ordinal === 150 || ordinal === 297)
        return { ...entry, outside: { kind: "mixed", outsideOnly: false } };
      if (ordinal === 151) return { ...entry, outside: { kind: "end" } };
      if (ordinal === 295 || ordinal === OPEN_AT) return withoutOutside(entry);
      return entry;
    },
  );
  return {
    rows: projectTranscriptRows(input),
    entries,
    lookup: buildTranscriptRecordLookup(messages, []),
  };
}

function openingFrame(): SnapshotFrame {
  const base = snapshot({
    rowCount: ROW_COUNT,
    tailFromOrdinal: 0,
    tailMessages: sourceMessages(),
  });
  return {
    ...base,
    snapshot: {
      ...base.snapshot,
      focusedIndex: { ruleVersion: BOTS_VIEW_RULE_VERSION },
    },
  };
}

function tailRows(host: HostTranscript): TranscriptListRow[] {
  return sourceMessages().map((message, ordinal) => {
    const entry = host.entries[ordinal];
    const base = model(entry.rowId);
    if (message.role !== "user") throw new Error("Expected a user tail row");
    return {
      kind: "hydrated",
      key: entry.rowId,
      ordinal,
      part: null,
      model: {
        ...base,
        role: "user",
        createdAt: message.timestamp,
        externalMessage:
          message.message.kind === "external" ? message.message : undefined,
      },
    };
  });
}

function openingAt(host: HostTranscript): ViewOpening {
  const anchor = host.entries[OPEN_AT];
  return {
    savedPlace: {
      mode: "free-scrolling",
      anchorMessageId: anchor.rowId,
      anchorRowKey: anchor.rowId,
      anchorIndex: OPEN_AT,
      offset: 0,
    },
    oldHistory: null,
  };
}

function projection(
  rows: readonly TranscriptListRow[],
  skeleton: TranscriptWindow["skeleton"],
  awaitingIndex: boolean,
) {
  return foldOutsideActivity({
    rows,
    turnEvents: new Map(),
    skeleton,
    awaitingIndex,
    opened: new Set(),
  });
}

function indexedWindow(host: HostTranscript, epoch: number): TranscriptWindow {
  return {
    ...emptyTranscriptWindow(),
    epoch,
    rowCount: host.entries.length,
    indexRevision: epoch,
    skeleton: host.entries,
    skeletonComplete: true,
    skeletonStreamCoveredThrough: host.entries.length,
    focused: { ruleVersion: BOTS_VIEW_RULE_VERSION },
  };
}

function wantedOpening(
  window: TranscriptWindow,
  opening: ViewOpening,
): readonly number[] | null {
  return openingScreenOrdinals({
    window,
    index: "focused",
    opening,
    screenHeightPx: 3 * PLACEHOLDER_MIN_HEIGHT_PX,
    exchangePeers: window.exchangePeers,
  });
}

function shiftHost(host: HostTranscript): HostTranscript {
  return {
    ...host,
    entries: [skeletonEntry("restream-prefix"), ...host.entries],
  };
}

function shiftRows(rows: readonly TranscriptListRow[]): TranscriptListRow[] {
  const prefixId = "restream-prefix";
  const prefix: TranscriptListRow = {
    kind: "hydrated",
    key: prefixId,
    ordinal: 0,
    part: null,
    model: { ...model(prefixId), role: "user" },
  };
  return [
    prefix,
    ...rows.map((row) => {
      if (row.kind !== "hydrated" || row.ordinal === null)
        throw new Error("Expected a placed hydrated opening row");
      return { ...row, ordinal: row.ordinal + 1 };
    }),
  ];
}

describe("outside activity in a chat's opening transcript", () => {
  let harness: Harness;

  beforeEach(() => {
    vi.stubGlobal("innerHeight", 3 * PLACEHOLDER_MIN_HEIGHT_PX);
    harness = createHarness("focused", true);
  });

  afterEach(() => {
    cleanup();
    harness.handle.dispose();
    vi.unstubAllGlobals();
  });

  it("uses the ordinary suffix and streamed index without walking it again to look for activity", () => {
    let reads = 0;
    const entries = Array.from({ length: ROW_COUNT }, (_, i) => ({
      ...skeletonEntry(String(i)),
      get outside() {
        reads += 1;
        return undefined;
      },
    }));
    const rows: TranscriptListRow[] = [
      { kind: "hydrated", key: "0", ordinal: 0, part: null, model: model("0") },
    ];
    const initial = applyWindowedSnapshot(
      emptyTranscriptWindow(),
      {
        epoch: 1,
        rowCount: entries.length,
        indexRevision: null,
        tail: {
          fromOrdinal: entries.length,
          rowIds: [],
          messages: [],
          events: [],
        },
        indexSuffix: {
          base: null,
          indexRevision: 1,
          fromOrdinal: entries.length - 64,
          entries: entries.slice(-64),
        },
      },
      null,
      null,
    );
    const partial = applySkeletonChunk(initial, {
      epoch: 1,
      fromOrdinal: 0,
      entries: entries.slice(0, 100),
      isFinal: false,
    });
    const complete = applySkeletonChunk(partial, {
      epoch: 1,
      fromOrdinal: 100,
      entries: entries.slice(100),
      isFinal: true,
    });
    expect(initial.carriedSkeleton.at(-1)).toBe(entries.at(-1));
    expect(complete.skeletonComplete).toBe(true);
    for (const window of [initial, partial, complete]) {
      reads = 0;
      expect(
        foldOutsideActivity({
          rows,
          turnEvents: new Map(),
          skeleton: window.skeleton,
          carried: window.carriedSkeleton,
          opened: new Set(),
        }).rows,
      ).toBe(rows);
      expect(reads).toBe(0);
    }
  });

  it("holds only the ordinary and mixed rows needed at the saved opening place", () => {
    const host = outsideHost();
    const window = indexedWindow(host, 1);
    const opening = openingAt(host);
    const store = harness.handle.store;
    store.setState({ snapshotLoaded: true, transcriptWindow: window });
    const { result } = renderHook(() =>
      useFirstScreenLoaded(store, {
        index: "focused",
        opening,
        replaces: false,
        standing: "current",
      }),
    );

    expect(wantedOpening(window, opening)).toEqual([295, 297, OPEN_AT]);
    expect(result.current).toBe(false);
    expect(store.getState().heldReadOrdinals).toEqual([295, 297, OPEN_AT]);
  });

  it("keeps opening line keys, counts, and the saved anchor through snapshot adoption and reindex", () => {
    const stream = streamAt(harness.session, 0);
    const host = outsideHost();
    const rows = tailRows(host);
    const noIndex = Array.from({ length: ROW_COUNT }, () => undefined);
    const firstDraw = projection(rows, noIndex, true);
    const openingLines = [...firstDraw.lines.values()];
    expect(openingLines).toHaveLength(2);
    expect(openingLines.map((line) => line.counts)).toEqual([[], []]);
    expect(openingLines.map((line) => line.complete)).toEqual([false, false]);

    const frame = openingFrame();
    stream.callbacks.openingTranscript?.onFrame(openingTextOf(frame, []));
    const openingTranscript = harness.handle.store.getState().openingTranscript;
    if (openingTranscript === null)
      throw new Error("Expected the loaded outside tail before snapshot");
    expect(openingTranscript.transcriptWindow.rowCount).toBe(ROW_COUNT);

    const firstChunk = hostSkeleton(host, 1, {
      fromOrdinal: 0,
      toOrdinal: host.entries.length,
    });
    act(() => stream.callbacks.onSkeletonChunk(firstChunk));
    const beforeSnapshot = harness.handle.store.getState().openingTranscript;
    if (beforeSnapshot === null)
      throw new Error("Expected opening transcript before live snapshot");
    const counted = projection(
      rows,
      beforeSnapshot.transcriptWindow.skeleton,
      false,
    );
    const countedLines = [...counted.lines.values()];
    expect(countedLines.map((line) => line.id)).toEqual(
      openingLines.map((line) => line.id),
    );
    expect(countedLines.map((line) => line.counts)).toEqual([
      ["150 messages"],
      ["148 messages"],
    ]);
    expect(
      wantedOpening(beforeSnapshot.transcriptWindow, openingAt(host)),
    ).toEqual([295, 297, OPEN_AT]);

    act(() => stream.callbacks.onWindowedSnapshot(frame));
    const adopted = harness.handle.store.getState().transcriptWindow;
    const adoptedLines = [
      ...projection(rows, adopted.skeleton, false).lines.values(),
    ];
    expect(adoptedLines.map((line) => line.id)).toEqual(
      openingLines.map((line) => line.id),
    );
    expect(adoptedLines.map((line) => line.counts)).toEqual([
      ["150 messages"],
      ["148 messages"],
    ]);
    expect(wantedOpening(adopted, openingAt(host))).toEqual([
      295,
      297,
      OPEN_AT,
    ]);

    const restreamedHost = shiftHost(host);
    act(() =>
      stream.callbacks.onIndexChanged(
        indexChanged({
          epoch: 2,
          rowCount: restreamedHost.entries.length,
          indexRevision: 2,
          changes: [{ type: "reindexed" }],
        }),
      ),
    );
    act(() =>
      stream.callbacks.onSkeletonChunk(
        hostSkeleton(restreamedHost, 2, {
          fromOrdinal: 0,
          toOrdinal: restreamedHost.entries.length,
        }),
      ),
    );

    const restreamed = harness.handle.store.getState().transcriptWindow;
    const movedLines = [
      ...projection(shiftRows(rows), restreamed.skeleton, false).lines.values(),
    ];
    expect(movedLines.map((line) => line.id)).toEqual(
      openingLines.map((line) => line.id),
    );
    expect(movedLines.map((line) => line.counts)).toEqual([
      ["150 messages"],
      ["148 messages"],
    ]);
    expect(wantedOpening(restreamed, openingAt(host))).toEqual([296, 298, 300]);
    expect(restreamed.skeleton[300]?.rowId).toBe(host.entries[OPEN_AT]?.rowId);
  });
});
