import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { ChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import {
  DETAILED_ROWS_WAIT_MS,
  loadDetailedFromMessage,
} from "@/stores/chats/load-detailed-from-message";
import {
  holdsEveryRecordFrom,
  type OrdinalRange,
} from "@/stores/chats/transcript-window";
import {
  CHAT_ID,
  EPIC_ID,
  createViewportHarness,
  indexChanged,
  snapshot,
  userMessage,
  type ViewportHarness,
} from "./held-records-host-fixture";

const EDITED = "m-10";
/** Fewer than any range the client asks for. */
const ROWS_PER_ANSWER = 7;

let harness: ViewportHarness;
let stop: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  harness = createViewportHarness();
  stop = () => undefined;
});

afterEach(() => {
  stop();
  harness.handle.dispose();
  vi.useRealTimers();
});

function messagesUpTo(rowCount: number) {
  return Array.from({ length: rowCount }, (_, at) =>
    userMessage(`m-${String(at)}`, at + 1),
  );
}

function entriesOf(rowCount: number) {
  return [
    ...buildRowSkeleton(
      {
        chatId: CHAT_ID,
        activeTurnId: null,
        messages: messagesUpTo(rowCount),
        events: [],
      },
      () => "",
      null,
    ),
  ];
}

/** The host opens an 80 row chat: its newest row, then its index. */
function openChat(chat: ViewportHarness, epoch: number): void {
  const frame = snapshot({
    rowCount: 80,
    tailFromOrdinal: 79,
    tailMessages: messagesUpTo(80).slice(79),
  });
  chat.deliverSnapshot({
    ...frame,
    snapshot: { ...frame.snapshot, transcriptEpoch: epoch },
  });
  chat.deliverSkeleton({
    kind: "skeletonChunk",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    chunk: {
      epoch,
      fromOrdinal: 0,
      entries: entriesOf(80),
      isFinal: true,
    },
  });
}

function answer(
  chat: ViewportHarness,
  request: ChatLoadRangeRequest,
  rowCount: number,
): void {
  const toOrdinal = Math.min(
    request.toOrdinal + 1,
    request.fromOrdinal + ROWS_PER_ANSWER,
  );
  const messages = messagesUpTo(rowCount).slice(request.fromOrdinal, toOrdinal);
  chat.deliverRange({
    kind: "range",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    range: {
      requestId: request.requestId,
      epoch: request.epoch,
      fromOrdinal: request.fromOrdinal,
      rowIds: messages.map(({ messageId }) => messageId),
      incompleteRowIds: [],
      messages,
      events: [],
      rowContext: {},
      reachedStart: request.fromOrdinal === 0,
      reachedEnd: toOrdinal === rowCount,
    },
  });
}

const answered = new Set<ChatLoadRangeRequest>();

/** The host answers in parts until the client asks for nothing more. */
function answerInParts(chat: ViewportHarness, rowCount: number): void {
  for (let round = 0; round < 100; round += 1) {
    const request = chat.rangeRequests.find((asked) => !answered.has(asked));
    if (request === undefined) return;
    answered.add(request);
    answer(chat, request, rowCount);
  }
  throw new Error("The client kept asking for rows");
}

/** Detailed as `serving` answers it, with `changed` telling the load. */
function detailedViews(serving: () => ViewportHarness) {
  const listeners = new Set<() => void>();
  let behind = false;
  const views: ChatTranscriptViews = {
    storeOf: () => serving().handle.store,
    open: () => undefined,
    openBehind: () => () => undefined,
    openHeld: () => () => undefined,
    rest: () => undefined,
    openAgain: () => undefined,
    resting: () => false,
    behind: () => behind,
    outOfReach: () => false,
    ready: () => true,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const changed = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const setBehind = (next: boolean): void => {
    behind = next;
    changed();
  };
  return { views, changed, setBehind };
}

function load(views: ChatTranscriptViews) {
  const onUnanswerable = vi.fn<() => void>();
  stop = loadDetailedFromMessage(views, EDITED, onUnanswerable);
  return onUnanswerable;
}

function loadHarness() {
  return load(detailedViews(() => harness).views);
}

function holdsEverything(chat: ViewportHarness): boolean {
  return holdsEveryRecordFrom(
    chat.handle.store.getState().transcriptWindow,
    EDITED,
  );
}

function visibleRange(chat: ViewportHarness) {
  return chat.handle.store.getState().transcriptWindow.visibleOrdinals;
}

/** The rows a view of this chat had on screen before the load. */
function showRows(chat: ViewportHarness, range: OrdinalRange): void {
  chat.handle.store.getState().reportVisibleTranscriptRange(range);
  answerInParts(chat, 80);
}

describe("loading Detailed's rows from an edited message", () => {
  beforeEach(() => {
    answered.clear();
    openChat(harness, 1);
  });

  it("goes on until every row is held when the host answers in parts", () => {
    const onUnanswerable = loadHarness();
    expect(holdsEverything(harness)).toBe(false);

    answerInParts(harness, 80);

    expect(holdsEverything(harness)).toBe(true);
    vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS);
    expect(onUnanswerable).not.toHaveBeenCalled();
  });

  it("gives up once when an answer is lost, and still takes late rows", () => {
    const onUnanswerable = loadHarness();

    vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS - 1);
    expect(onUnanswerable).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onUnanswerable).toHaveBeenCalledTimes(1);

    answerInParts(harness, 80);
    vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS);

    expect(holdsEverything(harness)).toBe(true);
    expect(onUnanswerable).toHaveBeenCalledTimes(1);
  });

  it("loads a row that arrives after everything was held", () => {
    const onUnanswerable = loadHarness();
    answerInParts(harness, 80);
    expect(holdsEverything(harness)).toBe(true);

    harness.deliverIndexChanged(
      indexChanged({
        epoch: 1,
        rowCount: 81,
        indexRevision: 1,
        changes: [{ type: "appended", entries: entriesOf(81).slice(80) }],
      }),
    );
    answerInParts(harness, 81);

    expect(holdsEverything(harness)).toBe(true);
    expect(
      harness.handle.store
        .getState()
        .messages.map(({ messageId }) => messageId),
    ).toContain("m-80");
    vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS);
    expect(onUnanswerable).not.toHaveBeenCalled();
  });

  it("loads them into another store that starts serving Detailed", () => {
    const second = createViewportHarness();
    openChat(second, 1);
    const firstRange = { fromOrdinal: 70, toOrdinal: 75 };
    const secondRange = { fromOrdinal: 60, toOrdinal: 65 };
    showRows(harness, firstRange);
    showRows(second, secondRange);
    let serving = harness;
    const { views, changed } = detailedViews(() => serving);
    const onUnanswerable = load(views);

    serving = second;
    changed();
    answerInParts(second, 80);
    vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS);

    expect.soft(holdsEverything(second)).toBe(true);
    expect.soft(onUnanswerable).not.toHaveBeenCalled();
    expect.soft(visibleRange(harness)).toEqual(firstRange);
    stop();
    expect.soft(visibleRange(second)).toEqual(secondRange);
    second.handle.dispose();
  });

  it("asks again when the same store shows a fresh window", () => {
    const { store } = harness.handle;
    const opened = store.getState().transcriptWindow;
    const reported: Array<OrdinalRange | null> = [];
    store.setState({
      reportVisibleTranscriptRange: (range) => {
        reported.push(range);
        store.setState((state) => ({
          transcriptWindow: {
            ...state.transcriptWindow,
            visibleOrdinals: range,
          },
        }));
      },
    });
    loadHarness();
    const rows = { fromOrdinal: 10, toOrdinal: 80 };
    expect(reported).toEqual([rows]);

    // Detailed's stream closed for good and was opened again.
    store.setState({ transcriptWindow: { ...opened } });

    expect(reported).toEqual([rows, rows]);
  });

  it("holds every row again after they are renumbered in place", () => {
    const onUnanswerable = loadHarness();
    answerInParts(harness, 80);

    openChat(harness, 2);
    expect(holdsEverything(harness)).toBe(false);
    answerInParts(harness, 80);
    vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS);

    expect(harness.handle.store.getState().transcriptWindow.epoch).toBe(2);
    expect(holdsEverything(harness)).toBe(true);
    expect(onUnanswerable).not.toHaveBeenCalled();
  });

  it("waits for the next snapshot of a stream that was ended, holding every row", () => {
    loadHarness();
    answerInParts(harness, 80);
    stop();
    const { views, setBehind } = detailedViews(() => harness);
    setBehind(true);
    const onUnanswerable = load(views);
    vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS - 1);

    // The snapshot leaves the window as it was.
    setBehind(false);
    vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS);

    expect(onUnanswerable).not.toHaveBeenCalled();
  });

  it("gives up on a stream that does not come back, though every row is held", () => {
    loadHarness();
    answerInParts(harness, 80);
    stop();
    const { views, setBehind } = detailedViews(() => harness);
    setBehind(true);
    const onUnanswerable = load(views);

    vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS);

    expect(onUnanswerable).toHaveBeenCalledTimes(1);
  });

  it("asks nothing by the old index of an ended stream", () => {
    const { views, setBehind } = detailedViews(() => harness);
    setBehind(true);
    const onUnanswerable = vi.fn<() => void>();
    // Sent while the stream was ended, so the old index has no such row.
    stop = loadDetailedFromMessage(views, "m-80", onUnanswerable);

    expect(onUnanswerable).not.toHaveBeenCalled();
    expect(visibleRange(harness)).toBeNull();
    vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS);
    expect(onUnanswerable).toHaveBeenCalledTimes(1);
  });
});
