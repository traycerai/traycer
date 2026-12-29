import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { TRANSCRIPT_RANGE_MAX_BYTES } from "@traycer/protocol/persistence/chat-transcript/read-range";
import {
  isOrdinalSeated,
  TRANSCRIPT_WINDOW_MAX_BYTES,
  type TranscriptIndex,
} from "@/stores/chats/transcript-window";
import {
  answer,
  createHarness,
  focusedFrame,
  oneRow,
  streamAt,
  viewsOf,
  type Harness,
} from "./chat-transcript-views-harness";
import {
  answerLastAsk,
  answerAsk,
  askAt,
  chatOf,
  chatWithLongTexts,
  deliver,
  snapshotOf,
  WORKER,
} from "./focused-exchange-chat-fixtures";
import {
  hostAnswer,
  hostSkeleton,
  indexChanged,
  type HostTranscript,
} from "./held-records-host-fixture";

/** What a chat's windows load of rows only an exchange between agents draws. */

const harnesses: Harness[] = [];

function harnessIn(opensIn: TranscriptIndex): Harness {
  const harness = createHarness(opensIn, true);
  harnesses.push(harness);
  return harness;
}

function makeWorkerAPeer(harness: Harness): void {
  if (harness.handle.setExchangePeers === undefined) {
    throw new Error("Expected setExchangePeers");
  }
  harness.handle.setExchangePeers(new Set([WORKER]));
}

/** Two rows that draw, then thirty of a worker's. */
const workerTail = () => chatOf(32, (at) => at >= 2);

afterEach(() => {
  for (const harness of harnesses.splice(0)) harness.handle.dispose();
  vi.useRealTimers();
});

describe("a Focused chat that ends in a worker's rows", () => {
  it("loads the last drawn row once while the visible history exceeds the budget", () => {
    const chat = chatWithLongTexts(32, (at) => {
      if (at === 0) return TRANSCRIPT_WINDOW_MAX_BYTES;
      // Keep the tail read to one small row, separate from the snapshot.
      return at === 28 ? TRANSCRIPT_RANGE_MAX_BYTES : 10;
    });
    const entries = [...chat.entries];
    entries[30] = {
      ...entries[30],
      focusedClass: "exchange",
      focusedExchangeAgentIds: [WORKER],
    };
    entries[31] = { ...entries[31], focusedClass: "none" };
    const harness = harnessIn("focused");
    const stream = streamAt(harness.session, 0);
    const { getState } = harness.handle.store;
    answer(stream, focusedFrame(snapshotOf(chat, 31)));
    getState().reportVisibleTranscriptRange({ fromOrdinal: 0, toOrdinal: 1 });
    answerLastAsk(stream, chat);
    expect(getState().transcriptWindow.hydratedBytes).toBeGreaterThan(
      TRANSCRIPT_WINDOW_MAX_BYTES,
    );

    stream.callbacks.onSkeletonChunk(
      hostSkeleton({ ...chat, entries }, 1, { fromOrdinal: 0, toOrdinal: 32 }),
    );
    for (let i = 1; i < stream.ranges.length && i <= 10; i++) {
      const request = askAt(stream, i);
      const reply = hostAnswer(chat, request, request.epoch);
      expect(reply.range.truncatedAtOrdinal).toBeUndefined();
      stream.callbacks.onRange(reply);
    }
    expect(stream.ranges.map((r) => [r.fromOrdinal, r.toOrdinal])).toEqual([
      [0, 0],
      [29, 29],
    ]);
    const window = getState().transcriptWindow;
    expect(window.skeletonComplete).toBe(true);
    expect(isOrdinalSeated(window, 0)).toBe(true);
    expect(isOrdinalSeated(window, 29)).toBe(true);
  });

  it("counts as loaded once the newest row that draws has its body", () => {
    const chat = workerTail();
    const harness = harnessIn("focused");
    const stream = streamAt(harness.session, 0);
    deliver(stream, "focused", chat, 32);

    expect(stream.ranges.at(-1)).toMatchObject({
      fromOrdinal: 0,
      toOrdinal: 1,
    });
    expect(harness.handle.store.getState().snapshotLoaded).toBe(false);

    answerLastAsk(stream, chat);

    expect(harness.handle.store.getState().snapshotLoaded).toBe(true);
  });

  it("asks for them once the worker is a peer", () => {
    const chat = workerTail();
    const harness = harnessIn("focused");
    const stream = streamAt(harness.session, 0);
    deliver(stream, "focused", chat, 32);
    answerLastAsk(stream, chat);
    const before = stream.ranges.length;

    makeWorkerAPeer(harness);

    expect(stream.ranges.slice(before)).toEqual([
      expect.objectContaining({ fromOrdinal: 12, toOrdinal: 31 }),
    ]);
  });

  it("asks for a peer's rows in a window opened afterwards", () => {
    const chat = workerTail();
    const harness = harnessIn("detailed");
    answer(streamAt(harness.session, 0), oneRow("mine", 1));
    makeWorkerAPeer(harness);
    viewsOf(harness).open("focused");
    const stream = streamAt(harness.beside, 0);

    deliver(stream, "focused", chat, 32);

    // The complete index leaves the last ask at the newest rows: it does not
    // move it to the rows before the peer's.
    expect(stream.ranges.at(-1)).toMatchObject({
      fromOrdinal: 12,
      toOrdinal: 31,
    });
  });
});

describe("the first report of what is on screen", () => {
  /**
   * The asks a window makes once `[57, 60)` of sixty rows is reported on
   * screen, with the rows from `tailFromOrdinal` on loaded. An ask names its
   * last row.
   */
  function asksAbove(
    index: TranscriptIndex,
    chat: HostTranscript,
    tailFromOrdinal: number,
  ) {
    const harness = harnessIn(index);
    const stream = streamAt(harness.session, 0);
    deliver(stream, index, chat, tailFromOrdinal);
    harness.handle.store
      .getState()
      .reportVisibleTranscriptRange({ fromOrdinal: 57, toOrdinal: 60 });
    vi.advanceTimersByTime(100);
    return stream.ranges.map(({ fromOrdinal, toOrdinal }) => ({
      fromOrdinal,
      toOrdinal,
    }));
  }

  it("asks a Focused window for a page above the view, with no scroll", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const allDraw = chatOf(60, () => false);
    // Of the thirty rows from 27 to the view, ten draw.
    const mostlyWorker = chatOf(60, (at) => at >= 27 && at < 47);

    expect(asksAbove("focused", allDraw, 57)).toEqual([
      { fromOrdinal: 37, toOrdinal: 56 },
    ]);
    // Twelve rows that draw above the view are under a page; 25 are over it.
    expect(asksAbove("focused", allDraw, 45)).toEqual([
      { fromOrdinal: 25, toOrdinal: 44 },
    ]);
    expect(asksAbove("focused", allDraw, 32)).toEqual([]);
    expect(asksAbove("focused", mostlyWorker, 27)).toEqual([
      { fromOrdinal: 7, toOrdinal: 26 },
    ]);
    expect(asksAbove("detailed", allDraw, 57)).toEqual([]);
  });
});

describe("a Focused snapshot held for its newest row", () => {
  /** Three rows with no tail, then an answer that brings the first two. */
  function heldSnapshot() {
    const chat = chatOf(3, () => false);
    const harness = harnessIn("focused");
    const stream = streamAt(harness.session, 0);
    deliver(stream, "focused", chat, 3);
    answerAsk(stream, chat, {
      ...askAt(stream, -1),
      fromOrdinal: 0,
      toOrdinal: 1,
    });
    const state = () => harness.handle.store.getState();
    expect(state().snapshotLoaded).toBe(false);
    return { chat, stream, state, store: harness.handle.store };
  }

  it("completes once the index says the newest row draws nothing", () => {
    const { chat, stream, state, store } = heldSnapshot();
    const derived = {
      latestAssistantUsage: null,
      pinnedTodo: null,
      pinnedTaskTodoItems: [],
      latestForkableAssistantMessageId: "from-the-index-change",
      restorableSetupInterruption: null,
      interviewAnswerability: [],
      latestAssistantAuthFailureTurnKey: null,
      setupCardWindows: [],
    };
    const loadedWith: unknown[] = [];
    onTestFinished(
      store.subscribe((next, previous) => {
        if (next.snapshotLoaded && !previous.snapshotLoaded)
          loadedWith.push(next.transcriptDerived);
      }),
    );

    stream.callbacks.onIndexChanged({
      ...indexChanged({
        epoch: 1,
        rowCount: 3,
        indexRevision: 1,
        changes: [
          {
            type: "updated",
            entries: [
              {
                ordinal: 2,
                entry: { ...chat.entries[2], focusedClass: "none" },
              },
            ],
          },
        ],
      }),
      derived,
    });

    expect(state().snapshotLoaded).toBe(true);
    expect(loadedWith).toEqual([derived]);
  });

  it("does not complete on an index that is void", () => {
    const { stream, state } = heldSnapshot();

    stream.callbacks.onIndexChanged(
      indexChanged({
        epoch: 2,
        rowCount: 0,
        indexRevision: 1,
        changes: [{ type: "reindexed" }],
      }),
    );

    expect(state().snapshotLoaded).toBe(false);
  });
});
