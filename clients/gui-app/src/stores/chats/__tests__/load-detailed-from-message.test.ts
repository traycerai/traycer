import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { ChatTranscriptViews } from "@/stores/chats/chat-transcript-views";
import {
  DETAILED_ROWS_WAIT_MS,
  loadDetailedFromMessage,
} from "@/stores/chats/load-detailed-from-message";
import { holdsEveryRecordFrom } from "@/stores/chats/transcript-window";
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
function openChat(): void {
  harness.deliverSnapshot(
    snapshot({
      rowCount: 80,
      tailFromOrdinal: 79,
      tailMessages: messagesUpTo(80).slice(79),
    }),
  );
  harness.deliverSkeleton({
    kind: "skeletonChunk",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    chunk: {
      epoch: 1,
      fromOrdinal: 0,
      entries: entriesOf(80),
      isFinal: true,
    },
  });
}

function answer(request: ChatLoadRangeRequest, rowCount: number): void {
  const toOrdinal = Math.min(
    request.toOrdinal + 1,
    request.fromOrdinal + ROWS_PER_ANSWER,
  );
  const messages = messagesUpTo(rowCount).slice(request.fromOrdinal, toOrdinal);
  harness.deliverRange({
    kind: "range",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    range: {
      requestId: request.requestId,
      epoch: 1,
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

const answered = new Set<string>();

/** The host answers in parts until the client asks for nothing more. */
function answerInParts(rowCount: number): void {
  for (let round = 0; round < 100; round += 1) {
    const request = harness.rangeRequests.find(
      ({ requestId }) => !answered.has(requestId),
    );
    if (request === undefined) return;
    answered.add(request.requestId);
    answer(request, rowCount);
  }
  throw new Error("The client kept asking for rows");
}

function load() {
  const views: ChatTranscriptViews = {
    storeOf: () => harness.handle.store,
    open: () => undefined,
    ready: () => true,
    subscribe: () => () => undefined,
  };
  const onUnanswerable = vi.fn<() => void>();
  stop = loadDetailedFromMessage(views, EDITED, onUnanswerable);
  return onUnanswerable;
}

function holdsEverything(): boolean {
  return holdsEveryRecordFrom(
    harness.handle.store.getState().transcriptWindow,
    EDITED,
  );
}

describe("loading Detailed's rows from an edited message", () => {
  beforeEach(() => {
    answered.clear();
    openChat();
  });

  it("goes on until every row is held when the host answers in parts", () => {
    const onUnanswerable = load();
    expect(holdsEverything()).toBe(false);

    answerInParts(80);

    expect(holdsEverything()).toBe(true);
    vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS);
    expect(onUnanswerable).not.toHaveBeenCalled();
  });

  it("gives up once when an answer is lost, and still takes late rows", () => {
    const onUnanswerable = load();

    vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS - 1);
    expect(onUnanswerable).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onUnanswerable).toHaveBeenCalledTimes(1);

    answerInParts(80);
    vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS);

    expect(holdsEverything()).toBe(true);
    expect(onUnanswerable).toHaveBeenCalledTimes(1);
  });

  it("loads a row that arrives after everything was held", () => {
    const onUnanswerable = load();
    answerInParts(80);
    expect(holdsEverything()).toBe(true);

    harness.deliverIndexChanged(
      indexChanged({
        epoch: 1,
        rowCount: 81,
        indexRevision: 1,
        changes: [{ type: "appended", entries: entriesOf(81).slice(80) }],
      }),
    );
    answerInParts(81);

    expect(holdsEverything()).toBe(true);
    expect(
      harness.handle.store
        .getState()
        .messages.map(({ messageId }) => messageId),
    ).toContain("m-80");
    vi.advanceTimersByTime(DETAILED_ROWS_WAIT_MS);
    expect(onUnanswerable).not.toHaveBeenCalled();
  });
});
