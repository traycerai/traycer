import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { openChatSubscribeWindowedServerFrameSchemaV183 } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  outsideRow,
  priya,
  turn,
  post,
  posted,
  reply,
  drawWorker,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { steer } from "@/components/courier/__tests__/courier-webhook-folds-support";
import {
  createActivityProjection,
  foldOutsideActivity,
} from "@/components/courier/courier-outside-folds";
import {
  evictTranscriptWindowToBudget,
  isOrdinalSeated,
  MAX_HISTORY_READ_ROWS,
  TRANSCRIPT_WINDOW_MAX_BYTES,
} from "@/stores/chats/transcript-window";
import {
  sliceTranscriptRange,
  TRANSCRIPT_RANGE_MAX_BYTES,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import { recordByteLength } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { useCheckingPosts } from "@/components/courier/use-checking-posts";
import { TranscriptOnScreenContext } from "@/stores/chats/use-transcript-on-screen";
import { checkingPostReads } from "@/stores/chats/checking-post-reads";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useStore } from "zustand";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  createChatSessionStore,
  HYDRATION_REQUEST_TIMEOUT_MS,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { jumpLandingPlace } from "@/components/chat/chat-messages-scroll-helpers";
import type { ViewOpening } from "@/stores/chats/opening-screen";
import type {
  TranscriptIndex,
  TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  holdsFirstScreen,
  useFirstScreenLoaded,
} from "@/stores/chats/use-first-screen-loaded";
import { AT_THE_NEWEST } from "./background-transcript-fixtures";
import {
  connect,
  fakeStreams,
  inIndex,
  storeOptions,
  streamAt,
} from "./chat-transcript-views-harness";
import {
  answerLastAsk,
  answerAsk,
  askAt,
  chatOf,
  deliver,
  hostChat,
  snapshotOf,
} from "./focused-exchange-chat-fixtures";
import {
  CHAT_ID,
  hostAnswer,
  hostSkeleton,
  userMessage,
} from "./held-records-host-fixture";
import { emitOpeningText } from "./opening-text-frames";
import { plainContent } from "./waiting-send-harness";

const handles: ChatSessionStoreHandle[] = [];
const current = CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  for (const handle of handles.splice(0)) handle.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function checkingPost(at: number, target: string) {
  return post("post", at, target, {
    status: "checking",
    cause: null,
    dismissed: false,
  });
}

function checkingPair() {
  return [
    outsideRow(priya("u-0", 0)),
    outsideRow(priya("u-1", 1)),
    ...[2, 3].map((i) =>
      turn("t-" + String(i), i, [
        checkingPost(i, "u-" + String(i - 2)),
        reply("send", i, null),
      ]),
    ),
  ];
}

function activitySession(index: TranscriptIndex, minor: number) {
  const session = fakeStreams(true, minor);
  const handle = createChatSessionStore({
    ...storeOptions(session),
    transcriptViews: {
      opensIn: index,
      streamClientFactory: fakeStreams(true, minor).factory,
    },
  });
  handles.push(handle);
  return { handle, stream: streamAt(session, 0) };
}

function coldChat(
  index: TranscriptIndex,
  kind: "agent" | "bot",
  minor: number,
  mixed: readonly number[] | number | "posts" | null,
) {
  const { handle, stream } = activitySession(index, minor);
  connect(stream);
  const size = typeof mixed === "number" ? mixed + 21 : 80;
  const base =
    mixed === "posts"
      ? hostChat(
          [
            ...checkingPair(),
            ...Array.from({ length: size - 4 }, (_, i) =>
              userMessage("u-" + String(i + 4), i + 4),
            ),
          ],
          () => false,
        )
      : chatOf(size, () => false);
  const entries = base.entries.map((entry, ordinal): RowSkeletonEntry => {
    if (minor < current || mixed === null || mixed === "posts") return entry;
    if (
      typeof mixed === "number"
        ? ordinal > 0 && ordinal <= mixed
        : mixed.includes(ordinal)
    )
      return { ...entry, outside: { kind: "mixed", outsideOnly: true } };
    if (ordinal % 2 === 1)
      return { ...entry, outside: { kind: "work", outsideOnly: true } };
    return {
      ...entry,
      outside: {
        kind: "arrival",
        provider: "slack",
        placeId: "eng",
        name: "#eng",
        conversation: entry.rowId,
        messageId: entry.rowId,
        category: "message",
        count: 1,
        replyable: true,
        activity: "ended",
      },
    };
  });
  const chat = { ...base, entries };
  const frame = snapshotOf(chat, entries.length);
  const full = {
    ...frame,
    snapshot: { ...frame.snapshot, chatKind: kind, chatRole: { kind } },
  };
  const snapshot = inIndex(index, full);
  const { callbacks } = stream;
  const chunk = (fromOrdinal: number, toOrdinal: number) =>
    callbacks.onSkeletonChunk(
      hostSkeleton(chat, 1, { fromOrdinal, toOrdinal }),
    );
  const draw = (opening: ViewOpening) =>
    renderHook(() =>
      useFirstScreenLoaded(handle.store, {
        index,
        opening,
        standing: "current",
        replaces: false,
        firstPresentation: true,
      }),
    ).result;
  return {
    chat,
    stream,
    draw,
    openingTail: () =>
      emitOpeningText(
        callbacks,
        inIndex(index, snapshotOf(chat, size - 20)),
        [],
      ),
    ordinaryPrefix: (count: number) => {
      entries.splice(0, count, ...base.entries.slice(0, count));
    },
    reviseBody: (ordinal: number) => {
      entries[ordinal] = { ...entries[ordinal], bodyDigest: "different" };
    },
    append: () => {
      const longer = chatOf(81, () => false);
      const tail = snapshotOf(longer, 60);
      callbacks.onWindowedSnapshot(
        inIndex(index, {
          ...tail,
          snapshot: {
            ...tail.snapshot,
            chatKind: kind,
            chatRole: { kind },
            transcriptEpoch: 2,
            indexRevision: 2,
            indexSuffix: {
              base: { epoch: 1, indexRevision: 1 },
              indexRevision: 2,
              fromOrdinal: 80,
              entries: longer.entries.slice(80),
            },
          },
        }),
      );
    },
    prime: (
      fromOrdinal: number,
      served: "inline" | "full" | "mismatch" | "partial" | undefined,
    ) => {
      const openingRows =
        served &&
        [29, 51].map((at) => ({
          fromOrdinal: at,
          rowIds: [
            served === "mismatch" && at === 29 ? "stale" : entries[at].rowId,
          ],
          messages: snapshotOf(chat, at).snapshot.tail.messages.slice(0, 1),
          events: [],
        }));
      const tail = snapshotOf(chat, size - 20);
      callbacks.onWindowedSnapshot(
        inIndex(served === "full" ? "detailed" : index, {
          ...full,
          snapshot: {
            ...full.snapshot,
            ...tail.snapshot,
            chatKind: kind,
            chatRole: { kind },
            openingRows:
              served === "partial" ? openingRows?.slice(1) : openingRows,
            indexRevision: null,
            indexSuffix: {
              base: null,
              indexRevision: 1,
              fromOrdinal,
              entries: entries.slice(fromOrdinal),
            },
          },
        }),
      );
    },
    refused: () => {
      const request = askAt(stream, -1);
      callbacks.onRange(
        hostAnswer(
          chatOf(size, () => false),
          request,
          request.epoch - 1,
        ),
      );
    },
    shortAnswer: () => {
      const request = askAt(stream, -1);
      const reply = hostAnswer(
        chat,
        { ...request, maxBytes: 1 },
        request.epoch,
      );
      expect(reply.range.truncatedAtOrdinal).toBe(request.fromOrdinal + 1);
      callbacks.onRange(reply);
    },
    unavailable: () => {
      const request = askAt(stream, -1);
      const reply = hostAnswer(chat, request, request.epoch);
      callbacks.onRange({
        ...reply,
        range: {
          ...reply.range,
          messages: [],
          incompleteRowIds: reply.range.rowIds,
        },
      });
    },
    answer: (at: number) => answerAsk(stream, chat, askAt(stream, at)),
    disconnect: (status: "closed" | "reconnecting") =>
      callbacks.onConnectionStatus(status, null, null, null),
    chunk,
    live: () => callbacks.onWindowedSnapshot(snapshot),
    full: () => callbacks.onWindowedSnapshot(full),
    reconnect: () => {
      callbacks.onConnectionStatus("reconnecting", null, null, null);
      connect(stream);
      callbacks.onWindowedSnapshot(snapshot);
    },
    open: () => emitOpeningText(callbacks, snapshot, []),
    store: handle.store,
    state: handle.store.getState,
    serve: () => answerLastAsk(stream, chat),
    asked: () =>
      stream.ranges.map(({ fromOrdinal, toOrdinal }) => [
        fromOrdinal,
        toOrdinal,
      ]),
  };
}

function readHeldArrival(messages: readonly Message[], held: number) {
  const row = userMessage("u-40", 40);
  if (row.role !== "user") throw new Error("Expected a user row");
  const tail = {
    ...row,
    message: {
      ...row.message,
      content: plainContent("x".repeat(TRANSCRIPT_WINDOW_MAX_BYTES)),
    },
  };
  const chat = hostChat([...messages, tail], () => false);
  const fullPage = sliceTranscriptRange(
    chat.rows,
    chat.lookup,
    { fromOrdinal: 20, toOrdinal: held, maxBytes: TRANSCRIPT_RANGE_MAX_BYTES },
    null,
  );
  expect(fullPage.truncatedAtOrdinal).toBe(held);
  const { handle, stream } = activitySession("focused", current);
  deliver(stream, "focused", chat, 41);
  answerLastAsk(stream, chat);
  const { getState } = handle.store;
  expect(getState().transcriptWindow.hydratedBytes).toBeGreaterThan(
    TRANSCRIPT_WINDOW_MAX_BYTES,
  );

  const release = getState().holdTranscriptOrdinal(held);
  for (let i = 1; i < stream.ranges.length && i <= 10; i++) {
    answerAsk(stream, chat, askAt(stream, i));
  }
  const ranges = stream.ranges
    .slice(1)
    .map((r) => [r.fromOrdinal, r.toOrdinal]);
  const seated = isOrdinalSeated(getState().transcriptWindow, held);
  release();
  return { ranges, seated };
}

it("loads a held arrival after the page around it was cut before its row", () => {
  const messages = Array.from({ length: 40 }, (_, at) => {
    const id = `u-${at}`;
    if (at < 20) return userMessage(id, at);
    const row = outsideRow(priya(id, at));
    // The 20 arrivals fit by record size alone (1,048,400 bytes), but
    // the host also charges the envelope and the row ids.
    const length = 52_420 - recordByteLength(row) + id.length;
    return {
      ...row,
      message: { ...row.message, content: plainContent("x".repeat(length)) },
    };
  });
  const { ranges, seated } = readHeldArrival(messages, 39);
  expect(ranges).toEqual([
    [20, 39],
    [39, 39],
  ]);
  expect(seated).toBe(true);
});

it("loads a held steer when its small index entry brings an oversized turn", () => {
  const messages = Array.from({ length: 40 }, (_, at) => {
    const id = `u-${at}`;
    if (at === 20 || at === 21) return outsideRow(priya(id, at));
    if (at !== 22) return userMessage(id, at);
    return turn("answer", 21, [
      steer("u-21", 21),
      {
        type: "text",
        blockId: "output",
        timestamp: 22,
        status: "completed",
        text: "x".repeat(TRANSCRIPT_RANGE_MAX_BYTES + 1),
        answersEvent: { messageId: "u-20" },
        providerNotice: null,
      },
    ]);
  });
  const { ranges, seated } = readHeldArrival(messages, 21);
  expect(ranges).toEqual([
    [20, 21],
    [21, 21],
  ]);
  expect(seated).toBe(true);
});

it.each([
  { index: "focused", kind: "bot" },
  { index: "detailed", kind: "agent" },
] satisfies { index: TranscriptIndex; kind: "bot" | "agent" }[])(
  "opens a bodyless $kind tail in $index without reading through the line",
  ({ index, kind }) => {
    const chat = coldChat(index, kind, current, []);
    chat.live();
    const loaded = chat.draw(AT_THE_NEWEST);
    act(() => chat.chunk(0, 40));
    expect(loaded.current).toBe(false);
    expect(chat.asked()).toEqual([]);
    act(() => chat.chunk(40, 80));
    expect(loaded.current).toBe(true);
    expect(chat.asked()).toEqual([]);
    expect(chat.state().readOlderFocusedRows(1024 * 1024, false)).toBe("done");

    const release = chat.state().holdTranscriptOrdinal(55);
    expect(chat.asked()).toEqual([[55, 55]]);
    release();
  },
);

it("reads just the mixed rows before showing a worker's first screen", () => {
  const chat = coldChat("detailed", "agent", current, [22, 75]);
  chat.live();
  chat.chunk(0, 80);
  const loaded = chat.draw(AT_THE_NEWEST);
  expect(loaded.current).toBe(false);
  expect(chat.asked()).toEqual([[22, 22]]);
  act(chat.serve);
  expect(chat.asked()).toEqual([
    [22, 22],
    [75, 75],
  ]);
  act(chat.serve);
  expect(loaded.current).toBe(true);
});

it("reads a mixed opening row before paint and adopts it through a live restream", () => {
  const chat = coldChat("focused", "bot", current, [51]);
  chat.open();
  const loaded = chat.draw(AT_THE_NEWEST);
  act(() => chat.chunk(0, 40));
  expect(chat.asked()).toEqual([]);
  act(() => chat.chunk(40, 80));
  expect(chat.asked()).toEqual([[51, 51]]);
  act(chat.serve);
  expect(loaded.current).toBe(false);
  const opening = chat.state().openingTranscript;
  if (!opening) throw new Error("Expected the opening transcript");
  expect(
    holdsFirstScreen(
      { snapshotLoaded: true, transcriptWindow: opening.transcriptWindow },
      "focused",
      AT_THE_NEWEST,
    ),
  ).toBe(true);
  act(chat.live);
  act(() => chat.chunk(0, 80));
  expect(loaded.current).toBe(true);
  expect(chat.state().openingTranscript).toBeNull();
  expect(chat.state().messages.map((message) => message.messageId)).toEqual([
    "u-51",
  ]);
  expect(chat.asked()).toEqual([[51, 51]]);
});

it("lets the live index finish a snapshot that overtakes the opening chunks", () => {
  const chat = coldChat("focused", "bot", current, []);
  chat.open();
  chat.chunk(0, 40);
  chat.live();
  chat.chunk(0, 80);
  expect(chat.state().snapshotLoaded).toBe(true);
  expect(chat.state().transcriptWindow.skeletonComplete).toBe(true);
  expect(chat.asked()).toEqual([]);
});

it("keeps the immediate tail read for the previous protocol and a bot's Detailed view", () => {
  const legacy = coldChat("focused", "bot", current - 1, []);
  legacy.live();
  expect(legacy.asked()).toEqual([[60, 79]]);
  const chat = coldChat("detailed", "bot", current, []);
  chat.live();
  expect(chat.asked()).toEqual([[60, 79]]);
});

it("shares overlapping 1.75 activity pages when the first tab leaves before its reply", () => {
  const chat = coldChat("focused", "bot", current - 1, []);
  chat.live();
  chat.serve();
  chat.chunk(0, 80);
  const hold = chat.state().holdTranscriptOrdinals;
  const first = hold(Array.from({ length: 20 }, (_, i) => 20 + i));
  const second = hold(Array.from({ length: 20 }, (_, i) => 15 + i));
  first();
  expect(chat.asked()).toEqual([
    [60, 79],
    [20, 39],
  ]);
  chat.serve();
  expect(chat.asked()).toEqual([
    [60, 79],
    [20, 39],
    [15, 19],
  ]);
  second();
  chat.serve();
  expect(chat.asked()).toHaveLength(3);
});

it.each([11, 12])(
  "keeps the full index readable in Detailed after a folded Focused opening at row %i",
  (first) => {
    const chat = coldChat("focused", "bot", current, []);
    chat.full();
    chat.chunk(0, 80);
    expect(holdsFirstScreen(chat.state(), "focused", AT_THE_NEWEST)).toBe(true);
    expect(chat.asked()).toEqual([]);
    expect(holdsFirstScreen(chat.state(), "detailed", AT_THE_NEWEST)).toBe(
      false,
    );
    chat.state().reportVisibleTranscriptRange({ fromOrdinal: 4, toOrdinal: 7 });
    expect(chat.asked()).toEqual([[4, 6]]);
    chat.serve();
    const release = chat.state().holdTranscriptOrdinals([first, first + 1]);
    expect(chat.asked()).toEqual([
      [4, 6],
      [first, first + 1],
    ]);
    release();
  },
);

it("opens at a link to an indexed arrival without asking for its neighbours", () => {
  const chat = coldChat("focused", "bot", current, []);
  chat.live();
  chat.chunk(0, 80);
  const loaded = chat.draw({
    ...AT_THE_NEWEST,
    savedPlace: jumpLandingPlace("u-8", "u-8"),
  });
  expect(chat.asked()).toEqual([[8, 8]]);
  act(chat.serve);
  expect(loaded.current).toBe(true);
});

it("keeps a closed tail cold through reconnect, then reads the opened conversation", () => {
  const chat = coldChat("focused", "bot", current, []);
  chat.live();
  chat.chunk(0, 80);
  chat.reconnect();
  chat.chunk(0, 40);
  chat.chunk(40, 80);
  expect(chat.asked()).toEqual([]);
  chat.state().reportVisibleTranscriptRange({
    fromOrdinal: 38,
    toOrdinal: 76,
    runs: [
      { fromOrdinal: 38, toOrdinal: 39 },
      { fromOrdinal: 75, toOrdinal: 76 },
    ],
  });
  chat.serve();
  expect(chat.asked()).toEqual([
    [38, 38],
    [75, 75],
  ]);
});

it("finishes a mixed tail even when a carried viewport only names an older conversation", () => {
  const chat = coldChat("focused", "bot", current, [79]);
  chat.open();
  chat.state().reportVisibleTranscriptRange({
    fromOrdinal: 38,
    toOrdinal: 39,
    runs: [{ fromOrdinal: 38, toOrdinal: 39 }],
  });
  chat.live();
  chat.chunk(0, 80);
  expect(chat.asked()).toEqual([[79, 79]]);
  chat.serve();
  expect(chat.state().snapshotLoaded).toBe(true);
  expect(chat.asked()).toEqual([
    [79, 79],
    [38, 38],
  ]);
});

it.each([51, 79])(
  "adopts the outstanding mixed row %i through a live restream",
  (ordinal) => {
    const chat = coldChat("focused", "bot", current, [ordinal]);
    chat.open();
    const loaded = chat.draw(AT_THE_NEWEST);
    act(() => chat.chunk(0, 80));
    expect(chat.asked()).toEqual([[ordinal, ordinal]]);
    act(chat.live);
    act(() => chat.chunk(0, 80));
    expect(chat.asked()).toEqual([[ordinal, ordinal]]);
    act(chat.serve);
    expect(loaded.current).toBe(true);
    expect(chat.state().messages.map((message) => message.messageId)).toEqual([
      `u-${ordinal}`,
    ]);
    expect(chat.asked()).toEqual([[ordinal, ordinal]]);
  },
);

it("retries an unanswered mixed opening read after its original deadline", () => {
  const chat = coldChat("focused", "bot", current, [51]);
  chat.open();
  const loaded = chat.draw(AT_THE_NEWEST);
  act(() => chat.chunk(0, 80));
  act(() => {
    vi.advanceTimersByTime(100);
  });
  act(chat.live);
  act(() => chat.chunk(0, 80));
  act(() => {
    vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS - 101);
  });
  expect(chat.asked()).toEqual([[51, 51]]);
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(chat.asked()).toEqual([
    [51, 51],
    [51, 51],
  ]);
  act(chat.serve);
  expect(loaded.current).toBe(true);
});

it.each([
  { index: "focused", kind: "bot" },
  { index: "detailed", kind: "agent" },
] satisfies { index: TranscriptIndex; kind: "bot" | "agent" }[])(
  "repeats the ordinary $kind tail read on adoption in $index",
  ({ index, kind }) => {
    const chat = coldChat(index, kind, current, null);
    chat.open();
    const loaded = chat.draw(AT_THE_NEWEST);
    act(() => chat.chunk(0, 80));
    expect(chat.asked()).toEqual([[60, 79]]);
    act(chat.live);
    act(() => chat.chunk(0, 80));
    expect(chat.asked()).toEqual([
      [60, 79],
      [60, 79],
    ]);
    act(chat.serve);
    expect(loaded.current).toBe(true);
    expect(chat.asked()).toEqual([
      [60, 79],
      [60, 79],
    ]);
  },
);

it.each([
  { index: "focused", kind: "bot" },
  { index: "detailed", kind: "agent" },
] satisfies { index: TranscriptIndex; kind: "bot" | "agent" }[])(
  "publishes each ordinary $kind index chunk once without redrawing before the tail reply",
  ({ index, kind }) => {
    const chat = coldChat(index, kind, current, null);
    chat.live();
    const windowRender = vi.fn();
    const screenRender = vi.fn();
    renderHook(() => {
      windowRender();
      return useStore(chat.store, (state) => state.transcriptWindow);
    });
    const loaded = renderHook(() => {
      screenRender();
      return useFirstScreenLoaded(chat.store, {
        index,
        opening: AT_THE_NEWEST,
        standing: "current",
        replaces: false,
        firstPresentation: true,
      });
    }).result;
    for (let from = 0; from < 80; from += 10) {
      windowRender.mockClear();
      screenRender.mockClear();
      act(() => chat.chunk(from, from + 10));
      expect(windowRender).toHaveBeenCalledTimes(1);
      expect(screenRender).not.toHaveBeenCalled();
    }
    expect(chat.asked()).toEqual([[60, 79]]);
    act(chat.serve);
    expect(loaded.current).toBe(true);
  },
);

it("asks together for the screen above a primed line and accepts reversed answers", () => {
  const chat = coldChat("focused", "bot", current, [29, 51]);
  chat.prime(0, undefined);
  const ready = chat.draw(AT_THE_NEWEST);
  expect(chat.asked()).toEqual([
    [51, 51],
    [29, 29],
  ]);
  act(() => chat.answer(1));
  expect(ready.current).toBe(false);
  act(() => chat.answer(0));
  expect(ready.current).toBe(true);
  expect(chat.state().transcriptWindow.skeletonComplete).toBe(false);
  act(() => chat.chunk(0, 80));
  expect(ready.current).toBe(true);
  expect(chat.asked()).toHaveLength(2);
});
it("leaves unconfirmed carried history out of a short priming suffix", () => {
  const chat = coldChat("focused", "bot", current, [29, 51]);
  chat.prime(50, undefined);
  const ready = chat.draw(AT_THE_NEWEST);
  expect(ready.current).toBe(false);
  expect(chat.asked()).toEqual([]);
  act(() => chat.chunk(0, 50));
  expect(chat.asked()).toEqual([
    [51, 51],
    [29, 29],
  ]);
});
it.each(["closed", "reconnecting", "unavailable"] as const)(
  "ends the folded opening wait on %s",
  (reason) => {
    const chat = coldChat("focused", "bot", current, [51]);
    chat.prime(0, undefined);
    const ready = chat.draw(AT_THE_NEWEST);
    expect(ready.current).toBe(false);
    expect(chat.asked()).toEqual([[51, 51]]);
    act(() => {
      if (reason === "unavailable") chat.unavailable();
      else chat.disconnect(reason);
    });
    expect(ready.current).toBe(true);
    expect(chat.asked()).toHaveLength(1);
  },
);

it("seats served rows on a Focused opening backed by a full index", () => {
  const chat = coldChat("focused", "bot", current, [29, 51]);
  chat.prime(0, "full");
  expect(chat.state().transcriptWindow.focused).toBeNull();
  expect(chat.draw(AT_THE_NEWEST).current).toBe(true);
  expect(chat.asked()).toEqual([]);
});

it("reveals the served tail when the first screen read expires", () => {
  const chat = coldChat("focused", "bot", current, [51]);
  chat.prime(0, undefined);
  const ready = chat.draw(AT_THE_NEWEST);
  expect(ready.current).toBe(false);
  act(() => {
    vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS);
  });
  expect(ready.current).toBe(true);
  expect(chat.asked()).toEqual([
    [51, 51],
    [51, 51],
  ]);
  act(() => chat.answer(1));
  expect(chat.state().messages.some((m) => m.messageId === "u-51")).toBe(true);
});

it("asks for every isolated gap in a folded opening together", () => {
  const chat = coldChat(
    "focused",
    "bot",
    current,
    [1, 3, 5, 7, 9, 11, 13, 15, 17],
  );
  chat.prime(0, undefined);
  const ready = chat.draw(AT_THE_NEWEST);
  expect(chat.asked()).toHaveLength(9);
  for (let at = 8; at >= 0; at--) act(() => chat.answer(at));
  expect(ready.current).toBe(true);
  expect(chat.asked()).toHaveLength(9);
  for (const [from, to] of chat.asked()) expect(from).toBe(to);
});

it("ignores superseded classes before and inside the priming suffix", () => {
  const chat = coldChat("focused", "bot", current, [51]);
  chat.prime(50, undefined);
  const window = chat.state().transcriptWindow;
  const first = window.carriedSkeleton[50];
  const skipped = window.carriedSkeleton[51];
  if (!first || !skipped) throw new Error("Expected the priming suffix");
  chat.store.setState({
    transcriptWindow: {
      ...window,
      skeleton: Array.from({ length: 80 }, (_, at) =>
        at === 51
          ? { ...skipped, focusedClass: "none" as const }
          : { ...first, rowId: "u-" + String(at) },
      ),
    },
  });
  const ready = chat.draw(AT_THE_NEWEST);
  expect(ready.current).toBe(false);
  expect(chat.asked()).toEqual([]);
  act(() => chat.chunk(0, 50));
  expect(chat.asked()).toEqual([[51, 51]]);
});

it.each(["same", "changed", "append", "split"])(
  "keeps matching first-screen reads when the index arrives (%s)",
  (change) => {
    const chat = coldChat("focused", "bot", current, [40, 51]);
    chat.ordinaryPrefix(30);
    chat.prime(0, undefined);
    const ready = chat.draw(AT_THE_NEWEST);
    const original = [
      [51, 51],
      [40, 40],
      [14, 29],
    ];
    expect(chat.asked()).toEqual(original);
    if (change === "changed") chat.reviseBody(40);
    if (change === "split") act(() => chat.chunk(0, 45));
    act(() => chat.chunk(change === "split" ? 45 : 0, 80));
    if (change === "append") act(chat.append);
    expect(chat.asked()).toEqual(
      change === "changed" ? [...original, [40, 40]] : original,
    );
    act(() => chat.answer(2));
    act(() => chat.answer(0));
    act(() => chat.answer(1));
    if (change === "changed") {
      expect(ready.current).toBe(false);
      act(() => chat.answer(3));
    }
    expect(ready.current).toBe(true);
  },
);
it.each(["before", "after"])(
  "starts both reads on opening text and answers %s adoption",
  (order) => {
    const chat = coldChat("focused", "bot", current, [29, 51]);
    chat.openingTail();
    const ready = chat.draw(AT_THE_NEWEST);
    act(() => chat.chunk(0, 80));
    expect(chat.asked()).toEqual([
      [51, 51],
      [29, 29],
    ]);
    if (order === "after") act(() => chat.prime(0, undefined));
    act(() => chat.answer(1));
    act(() => chat.answer(0));
    if (order === "before") act(() => chat.prime(0, undefined));
    expect(ready.current).toBe(true);
    expect(chat.asked()).toHaveLength(2);
  },
);

it.each(["inline", "partial", "mismatch"] as const)(
  "seats %s first-screen bodies in a priming snapshot",
  (served) => {
    const chat = coldChat("focused", "bot", current, [29, 51]);
    chat.prime(0, served);
    const ready = chat.draw(AT_THE_NEWEST);
    expect(chat.asked()).toEqual(served === "inline" ? [] : [[29, 29]]);
    if (served !== "inline") {
      expect(ready.current).toBe(false);
      act(chat.serve);
    }
    expect(ready.current).toBe(true);
    expect(chat.state().messages.map((m) => m.messageId)).toEqual(
      expect.arrayContaining(["u-29", "u-51"]),
    );
    act(() => chat.chunk(0, 80));
    expect(ready.current).toBe(true);
    expect(chat.asked()).toHaveLength(served === "inline" ? 0 : 1);
  },
);

it("does not carry an opening read across a new digest in the live primer", () => {
  const chat = coldChat("focused", "bot", current, [29, 51]);
  chat.openingTail();
  const ready = chat.draw(AT_THE_NEWEST);
  act(() => chat.chunk(0, 80));
  chat.reviseBody(29);
  act(() => chat.prime(0, undefined));
  act(() => chat.chunk(0, 80));
  expect(chat.asked()).toEqual([
    [51, 51],
    [29, 29],
    [29, 29],
  ]);
  act(() => chat.answer(0));
  act(() => chat.answer(1));
  expect(ready.current).toBe(false);
  act(() => chat.answer(2));
  expect(ready.current).toBe(true);
});

it("fills a tall Focused view above a collapsed tail, leaving older rows alone", () => {
  vi.stubGlobal("innerHeight", 1440);
  const chat = coldChat("focused", "bot", current, []);
  chat.ordinaryPrefix(50);
  chat.prime(0, undefined);
  const ready = chat.draw(AT_THE_NEWEST);
  expect(chat.asked()).toEqual([[17, 49]]);
  act(chat.serve);
  expect(ready.current).toBe(true);
});

it("releases a folded opening when only the last requested body answers", () => {
  const chat = coldChat("focused", "bot", current, [29, 51]);
  chat.prime(0, undefined);
  const ready = chat.draw(AT_THE_NEWEST);
  act(() => chat.answer(1));
  expect(ready.current).toBe(false);
  act(() => {
    vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS);
  });
  expect(ready.current).toBe(true);
});

it.each([true, false])(
  "retires a pre-snapshot folded wait when all answered is %s",
  (all) => {
    const chat = coldChat("focused", "bot", current, [29, 51]);
    chat.openingTail();
    chat.draw(AT_THE_NEWEST);
    act(() => chat.chunk(0, 80));
    act(() => chat.answer(1));
    if (all) act(() => chat.answer(0));
    act(() => {
      vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS);
    });
    const opening = chat.state().openingTranscript;
    if (!opening) throw new Error("Expected the opening transcript");
    expect(Boolean(opening.transcriptWindow.openingReadExpired)).toBe(!all);
    expect(
      holdsFirstScreen(
        { snapshotLoaded: true, transcriptWindow: opening.transcriptWindow },
        "focused",
        AT_THE_NEWEST,
      ),
    ).toBe(true);
  },
);

it("gives scroll reads priority and stops searching after unmount", () => {
  const chat = coldChat("focused", "bot", current, [3, 16, 23, 31, 42, 71]);
  chat.prime(0, undefined);
  chat.chunk(0, 80);
  const release = chat.state().watchCheckingPosts(10, ["u-10"]);
  expect(chat.asked()).toEqual([]);
  vi.advanceTimersByTime(100);
  expect(chat.asked()).toEqual([[16, 16]]);
  expect(chat.state().transcriptReadsSettled).toBe(true);
  const drop = chat.state().holdTranscriptOrdinal(7);
  expect(chat.asked().at(-1)).toEqual([7, 7]);
  release();
  chat.answer(1);
  drop();
  chat.answer(0);
  vi.advanceTimersByTime(100);
  expect(chat.asked()).toHaveLength(2);
  const detach = chat.state().watchCheckingPosts(10, ["u-10"]);
  vi.advanceTimersByTime(100);
  expect(chat.asked().slice(2)).toEqual([[23, 23]]);
  const earlier = chat.state().watchCheckingPosts(0, ["u-0"]);
  chat.answer(2);
  vi.advanceTimersByTime(100);
  expect(chat.asked().at(-1)).toEqual([3, 3]);
  earlier();
  detach();
});

it.each([2, 3])(
  "promotes an in-flight search containing row %i on demand",
  (at) => {
    const chat = coldChat("focused", "bot", current, [2, 3]);
    chat.prime(0, undefined);
    chat.chunk(0, 80);
    const unwatch = chat.state().watchCheckingPosts(0, ["u-0"]);
    vi.advanceTimersByTime(100);
    const release = chat.state().holdTranscriptOrdinal(at);
    expect(chat.asked()).toEqual([[2, 3]]);
    expect(chat.state().transcriptReadsSettled).toBe(false);
    chat.answer(0);
    expect(
      chat.state().messages.some((m) => m.messageId === "u-" + String(at)),
    ).toBe(true);
    expect(chat.state().transcriptReadsSettled).toBe(true);
    expect(chat.asked()).toHaveLength(1);
    release();
    unwatch();
  },
);

it("retries a lost check for pending posts only on a fresh connection", () => {
  const chat = coldChat("focused", "bot", current, [2, 4, 7, 11]);
  chat.prime(0, undefined);
  chat.chunk(0, 80);
  const unwatch = chat.state().watchCheckingPosts(0, ["u-0"]);
  vi.advanceTimersByTime(100);
  chat.answer(0);
  vi.advanceTimersByTime(100);
  expect(chat.asked()).toEqual([
    [2, 2],
    [4, 4],
  ]);
  chat.reconnect();
  chat.chunk(0, 80);
  vi.advanceTimersByTime(100);
  expect(chat.asked().slice(2)).toEqual([[4, 4]]);
  unwatch();
});

it("reads 2,048 consecutive mixed rows by page without retaining their bodies", () => {
  const chat = coldChat("focused", "bot", current, 2048);
  chat.prime(2048, undefined);
  chat.chunk(0, 2069);
  const unwatch = chat.state().watchCheckingPosts(0, ["u-0"]);
  let peak = 0;
  for (let from = 1; from <= 2048; from += MAX_HISTORY_READ_ROWS) {
    vi.advanceTimersByTime(100);
    expect(chat.asked().at(-1)).toEqual([
      from,
      Math.min(2048, from + MAX_HISTORY_READ_ROWS - 1),
    ]);
    chat.serve();
    peak = Math.max(peak, chat.state().transcriptWindow.records.messages.size);
  }
  vi.advanceTimersByTime(100);
  expect(chat.asked()).toHaveLength(Math.ceil(2048 / MAX_HISTORY_READ_ROWS));
  expect(peak).toBe(20);
  unwatch();
});

it("checks each digest a bounded number of times across 10,000 scattered gaps", () => {
  const chat = coldChat("focused", "bot", current, [2]);
  chat.prime(0, undefined);
  chat.chunk(0, 80);
  const window = chat.state().transcriptWindow;
  const entry = window.skeleton[2];
  if (!entry) throw new Error("Missing mixed entry");
  let reads = 0;
  const skeleton = Array.from({ length: 20001 }, (_, at) =>
    at % 2
      ? {
          ...entry,
          rowId: String(at),
          get bodyDigest() {
            reads++;
            return entry.bodyDigest;
          },
        }
      : undefined,
  );
  const large = { ...window, skeleton, rowCount: skeleton.length, spans: [] };
  const search = checkingPostReads(() => undefined);
  const release = search.watch(0, ["arrival"]);
  for (let i = 1; i < skeleton.length; i += 2) {
    expect(search.next(large, 1)).toEqual({ fromOrdinal: i, toOrdinal: i + 1 });
  }
  expect(search.next(large, 1)).toBeNull();
  expect(reads).toBe(10000);
  release();
});

it("splits consecutive mixed rows at the wire byte limit", () => {
  const chat = coldChat("focused", "bot", current, [2, 3, 4]);
  chat.prime(0, undefined);
  chat.chunk(0, 80);
  const window = chat.state().transcriptWindow;
  const skeleton = window.skeleton.map(
    (entry) =>
      entry && { ...entry, byteLength: TRANSCRIPT_RANGE_MAX_BYTES / 2 },
  );
  const search = checkingPostReads(() => undefined);
  const release = search.watch(0, ["arrival"]);
  const large = { ...window, skeleton };
  expect(search.next(large, 1)).toEqual({ fromOrdinal: 2, toOrdinal: 4 });
  expect(search.next(large, 1)).toEqual({ fromOrdinal: 4, toOrdinal: 5 });
  release();
});

it("does not retry unavailable or timed-out rows on remount", () => {
  const chat = coldChat("focused", "bot", current, [2, 4, 7]);
  chat.prime(0, undefined);
  chat.chunk(0, 80);
  const release = chat.state().watchCheckingPosts(0, ["u-0"]);
  vi.advanceTimersByTime(100);
  chat.unavailable();
  vi.advanceTimersByTime(HYDRATION_REQUEST_TIMEOUT_MS + 200);
  expect(chat.asked()).toEqual([
    [2, 2],
    [4, 4],
    [7, 7],
  ]);
  chat.serve();
  release();
  const remount = chat.state().watchCheckingPosts(0, ["u-0"]);
  vi.advanceTimersByTime(100);
  expect(chat.asked()).toHaveLength(3);
  remount();
});

function indexRows(skeleton: TranscriptWindow["skeleton"]) {
  return skeleton.flatMap((entry, ordinal) =>
    entry
      ? [
          {
            kind: "placeholder" as const,
            entry,
            key: entry.rowId,
            ordinal,
            provenance: "index" as const,
          },
        ]
      : [],
  );
}

function taggedReplyPage(
  messages: readonly OpenMessage[],
  entries: readonly RowSkeletonEntry[],
  from: number,
) {
  const turns = messages.map((message, i) => ({
    turnId:
      message.role === "assistant"
        ? "t/" + message.turnId
        : "m/" + message.messageId,
    terminal: true,
    state: "present",
    order: [
      { kind: "message", id: message.messageId, tag: "tag" + (from + i) },
    ],
    placement: {
      epoch: 1,
      indexRevision: 1,
      rows: [
        {
          rowId: entries[from + i].rowId,
          ordinal: from + i,
          hidden: false,
          context: {},
        },
      ],
    },
  }));
  const recordTags = {
    messages: Object.fromEntries(
      messages.map((m, i) => [m.messageId, "tag" + (from + i)]),
    ),
    events: {},
  };
  return { turns, recordTags };
}

function postSearch(minor: number) {
  const chat = coldChat("focused", "bot", minor, "posts");
  const { callbacks } = chat.stream;
  const entries = chat.chat.entries;
  const emit = (payload: unknown) => {
    const frame = openChatSubscribeWindowedServerFrameSchemaV183.parse(payload);
    if (
      !callbacks.onRecordFrame ||
      (frame.kind !== "range" &&
        frame.kind !== "turn" &&
        frame.kind !== "snapshot")
    )
      throw new Error("Expected tagged reply search frame");
    callbacks.onRecordFrame(frame);
  };
  function reopen() {
    const snapshot = inIndex("focused", snapshotOf(chat.chat, 60));
    const { tail } = snapshot.snapshot;
    const { turns, recordTags } = taggedReplyPage(
      tail.messages,
      entries,
      tail.fromOrdinal,
    );
    emit({
      ...snapshot,
      snapshot: {
        ...snapshot.snapshot,
        chatRole: { kind: "bot" },
        chatKind: "bot",
        accessVerdict: { kind: "allowed" },
        publication: { kind: "published" },
        indexRevision: null,
        recordIndexRevision: 1,
        indexSuffix: { base: null, indexRevision: 1, fromOrdinal: 0, entries },
        liveTurnIds: [],
        turns,
        tail: { ...tail, recordTags },
      },
    });
    const part = hostSkeleton(chat.chat, 1, { fromOrdinal: 0, toOrdinal: 80 });
    const chunk = { ...part.chunk, recordIndexRevision: 1 };
    callbacks.onSkeletonChunk({ ...part, chunk });
  }
  if (minor === 83) reopen();
  else {
    chat.prime(0, undefined);
    chat.chunk(0, 80);
  }
  function answer(short: boolean, stale: boolean) {
    const request = askAt(chat.stream, -1);
    const response = hostAnswer(
      chat.chat,
      short ? { ...request, maxBytes: 1 } : request,
      request.epoch,
    );
    if (minor === 82) return callbacks.onRange(response);
    const { range, ...base } = response;
    const { turns, recordTags } = taggedReplyPage(
      range.messages,
      entries,
      range.fromOrdinal,
    );
    emit({
      ...base,
      kind: "turn",
      turns,
      bodies: {
        messages: [],
        events: [],
        recordTags: { messages: {}, events: {} },
      },
      answer: null,
    });
    if (range.fromOrdinal === 2)
      expect(chat.state().transcriptWindow.checkingPosts).toBeUndefined();
    if (stale)
      for (const id of Object.keys(recordTags.messages))
        recordTags.messages[id] = "old";
    emit({ ...base, range: { ...range, recordTags } });
  }
  return { chat, answer, emit, reopen };
}

function activePosts(window: TranscriptWindow) {
  const { skeleton, checkingPosts } = window;
  const [line] = foldOutsideActivity({
    skeleton,
    checkingPosts,
    rows: indexRows(skeleton),
    turnEvents: new Map(),
    opened: new Set(),
  }).lines.values();
  return line.active;
}

it.each(["disconnect", "subscribe", "pending", "stale", "partial", "linked"])(
  "keeps a checking post searchable when an answer loses authority (%s)",
  (mode) => {
    const { chat, emit, reopen } = postSearch(83);
    const watch = () => chat.state().watchCheckingPosts(0, ["u-0", "u-1"]);
    let stop = watch();
    vi.advanceTimersByTime(100);
    const request = askAt(chat.stream, -1);
    const { range, ...base } = hostAnswer(chat.chat, request, request.epoch);
    const { turns, recordTags } = taggedReplyPage(
      range.messages,
      chat.chat.entries,
      range.fromOrdinal,
    );
    const wire = { ...base, range: { ...range, recordTags } };
    const empty = {
      messages: [],
      events: [],
      recordTags: { messages: {}, events: {} },
    };
    const frame = { ...base, kind: "turn", answer: null, turns };
    if (mode !== "stale" && mode !== "partial" && mode !== "linked")
      emit({
        ...frame,
        bodies: { messages: range.messages, events: [], recordTags },
      });
    const newer = turns.map((t, i) =>
      (mode === "partial" || mode === "linked") && i === 0
        ? t
        : { ...t, order: t.order.map((m) => ({ ...m, tag: "new-" + m.tag })) },
    );
    if (mode === "disconnect") chat.disconnect("reconnecting");
    else if (mode === "subscribe") chat.stream.callbacks.onSubscribeAttempt?.();
    else if (mode === "partial") {
      // Independent turns can publish separately. The same manifests in
      // one linked update wait until both current bodies are present.
      for (const t of newer) emit({ ...frame, turns: [t], bodies: empty });
    } else emit({ ...frame, turns: newer, bodies: empty });
    emit(wire);
    stop();
    expect(activePosts(chat.state().transcriptWindow)).toBe(
      mode === "partial" ? 1 : 0,
    );
    if (mode === "stale" || mode === "partial") {
      chat.disconnect("reconnecting");
      connect(chat.stream);
      chat.stream.callbacks.onSubscribeAttempt?.();
      reopen();
      stop = watch();
      vi.advanceTimersByTime(500);
      expect(chat.asked().filter(([from]) => from < 4)).toEqual([
        [2, 3],
        mode === "partial" ? [3, 3] : [2, 3],
      ]);
      stop();
    }
  },
);

it.each(
  [82, 83].flatMap((minor) =>
    [true, false].flatMap((promoted) =>
      [false, true].map((short) => ({ minor, promoted, short })),
    ),
  ),
)(
  "retains checking posts across an append on 1.$minor (promoted $promoted, cut $short)",
  ({ minor, promoted, short }) => {
    const { chat, emit } = postSearch(minor);
    const stop = chat.state().watchCheckingPosts(0, ["u-0", "u-1"]);
    vi.advanceTimersByTime(100);
    const req = askAt(chat.stream, -1);
    const { range, ...base } = hostAnswer(
      chat.chat,
      short ? { ...req, maxBytes: 1 } : req,
      req.epoch,
    );
    const drop = promoted ? chat.state().holdTranscriptOrdinal(3) : null;
    const { turns, recordTags } = taggedReplyPage(
      range.messages,
      chat.chat.entries,
      range.fromOrdinal,
    );
    if (minor === 83)
      emit({
        ...base,
        kind: "turn",
        turns,
        bodies: {
          messages: [],
          events: [],
          recordTags: { messages: {}, events: {} },
        },
        answer: null,
      });
    const longer = hostChat(
      [
        ...checkingPair(),
        ...Array.from({ length: 77 }, (_, i) =>
          userMessage("u-" + (i + 4), i + 4),
        ),
      ],
      () => false,
    );
    const tail = inIndex("focused", snapshotOf(longer, 60));
    const snapshot = {
      ...tail.snapshot,
      chatKind: "bot" as const,
      chatRole: { kind: "bot" as const },
      transcriptEpoch: 2,
      indexRevision: 2,
      indexSuffix: {
        base: { epoch: 1, indexRevision: 1 },
        indexRevision: 2,
        fromOrdinal: 80,
        entries: longer.entries.slice(80),
      },
    };
    if (minor === 82)
      chat.stream.callbacks.onWindowedSnapshot({ ...tail, snapshot });
    else {
      const page = taggedReplyPage(
        snapshot.tail.messages,
        longer.entries,
        snapshot.tail.fromOrdinal,
      );
      emit({
        ...tail,
        snapshot: {
          ...snapshot,
          accessVerdict: { kind: "allowed" },
          publication: { kind: "published" },
          liveTurnIds: [],
          recordIndexRevision: 2,
          turns: page.turns.map((t) => ({
            ...t,
            placement: { ...t.placement, epoch: 2, indexRevision: 2 },
          })),
          tail: { ...snapshot.tail, recordTags: page.recordTags },
        },
      });
    }
    if (minor === 83) emit({ ...base, range: { ...range, recordTags } });
    else chat.stream.callbacks.onRange({ ...base, range });
    vi.advanceTimersByTime(100);
    drop?.();
    chat.store.setState(({ transcriptWindow }) => ({
      transcriptWindow: evictTranscriptWindowToBudget(
        transcriptWindow,
        0,
        null,
        [],
      ),
    }));
    const window = chat.state().transcriptWindow;
    stop();
    expect(window.epoch).toBe(2);
    expect(window.invalidated).toBe(false);
    expect(activePosts(window)).toBe(short ? 1 : 2);
  },
);

it("does not remember an older tag offered for the same post", () => {
  const { chat, answer } = postSearch(83);
  const stop = chat.state().watchCheckingPosts(0, ["u-0", "u-1"]);
  vi.advanceTimersByTime(100);
  answer(false, true);
  expect(chat.state().transcriptWindow.checkingPosts).toBeUndefined();
  expect(isOrdinalSeated(chat.state().transcriptWindow, 2)).toBe(false);
  stop();
});

it.each(
  [82, 83].flatMap((minor) =>
    [true, false].flatMap((promoted) =>
      [true, false].map((short) => ({ minor, promoted, short })),
    ),
  ),
)(
  "keeps checking posts after eviction on 1.$minor (promoted $promoted, cut $short)",
  ({ minor, promoted, short }) => {
    const { chat, answer } = postSearch(minor);
    const release = chat.state().watchCheckingPosts(0, ["u-0", "u-1"]);
    vi.advanceTimersByTime(100);
    expect(chat.asked()).toEqual([[2, 3]]);
    const drop = promoted ? chat.state().holdTranscriptOrdinal(3) : null;
    answer(short, false);
    if (short) {
      vi.advanceTimersByTime(100);
      expect(chat.asked()).toEqual([
        [2, 3],
        [3, 3],
      ]);
      answer(false, false);
    }
    drop?.();
    const seated = () =>
      [2, 3].map((i) => isOrdinalSeated(chat.state().transcriptWindow, i));
    if (minor === 83) expect(seated()).toEqual([true, true]);
    chat.store.setState(({ transcriptWindow }) => ({
      transcriptWindow: evictTranscriptWindowToBudget(
        transcriptWindow,
        0,
        null,
        [],
      ),
    }));
    expect(seated()).toEqual([false, false]);
    vi.advanceTimersByTime(100);
    const { skeleton, checkingPosts } = chat.state().transcriptWindow;
    const project = createActivityProjection();
    const [line] = project({
      skeleton,
      checkingPosts,
      rows: indexRows(skeleton),
      turnEvents: new Map(),
      opened: new Set(),
    }).lines.values();
    release();
    expect(line.active).toBe(2);
    expect(chat.asked()).toHaveLength(short ? 2 : 1);
  },
);
it.each([
  { status: "confirmed", second: posted("second", 2, "u-1") },
  { status: "checking", second: checkingPost(2, "u-1") },
  {
    status: "failed",
    second: post("second", 2, "u-1", {
      status: "failed",
      cause: "no_answer",
      dismissed: false,
    }),
  },
])(
  "stops reading mixed rows only after every arrival has a confirmed post (second post $status)",
  ({ status, second }) => {
    const chat = hostChat(
      [
        outsideRow(priya("u-0", 0)),
        outsideRow(priya("u-1", 1)),
        turn("first-gap", 2, [
          {
            ...reply("first", 2, "u-0"),
            externalReply: { sendId: "first", status: "posted" },
          },
          second,
          reply("send", 2, null),
        ]),
        userMessage("boundary", 3),
        turn("later-gap", 4, [checkingPost(4, "u-1"), reply("send", 4, null)]),
        userMessage("u-5", 5),
      ],
      () => false,
    );
    const { handle, stream } = activitySession("focused", current);
    deliver(stream, "focused", chat, 5);
    const project = createActivityProjection();
    const { skeleton } = handle.store.getState().transcriptWindow;
    const input = {
      skeleton,
      rows: indexRows(skeleton),
      turnEvents: new Map(),
      opened: new Set<string>(),
    };
    const { result } = renderHook(
      () => {
        const checkingPosts = useStore(
          handle.store,
          (state) => state.transcriptWindow.checkingPosts,
        );
        const [line] = project({ ...input, checkingPosts }).lines.values();
        useCheckingPosts(line);
        return line.active;
      },
      {
        wrapper: ({ children }) => (
          <TranscriptOnScreenContext value={handle.store}>
            {children}
          </TranscriptOnScreenContext>
        ),
      },
    );
    const ranges = () => stream.ranges.map((r) => [r.fromOrdinal, r.toOrdinal]);
    vi.advanceTimersByTime(100);
    expect(ranges()).toEqual([[2, 2]]);
    act(() => answerLastAsk(stream, chat));
    vi.advanceTimersByTime(100);
    expect(result.current).toBe(status === "checking" ? 1 : 0);
    if (status === "confirmed") {
      expect(ranges()).toEqual([[2, 2]]);
    } else {
      expect(ranges()).toEqual([
        [2, 2],
        [4, 4],
      ]);
      act(() => answerLastAsk(stream, chat));
      expect(result.current).toBe(1);
    }
  },
);

it.each(
  [82, 83].flatMap((minor) =>
    ["ok", "missing", ...(minor === 83 ? ["stale", "repeat"] : [])].map(
      (mode) => ({ minor, mode }),
    ),
  ),
)(
  "continues after a short checking-post page on 1.$minor ($mode)",
  ({ minor, mode }) => {
    const { chat, emit, answer } = postSearch(minor);
    const watch = () => chat.state().watchCheckingPosts(0, ["u-0", "u-1"]);
    let stop = watch();
    vi.advanceTimersByTime(100);
    const req = askAt(chat.stream, -1);
    const { range, ...base } = hostAnswer(chat.chat, req, req.epoch);
    const { turns } = taggedReplyPage(
      range.messages,
      chat.chat.entries,
      range.fromOrdinal,
    );
    const messagesById = new Map(chat.chat.lookup.messagesById);
    if (mode === "missing") messagesById.delete(range.messages[0].messageId);
    const host = {
      ...chat.chat,
      lookup: { ...chat.chat.lookup, messagesById },
    };
    const first = hostAnswer(host, { ...req, maxBytes: 1 }, req.epoch);
    expect(first.range.truncatedAtOrdinal).toBe(3);
    expect(first.range.incompleteRowIds).toEqual(
      mode === "missing" ? [range.rowIds[0]] : [],
    );
    const tags = taggedReplyPage(
      first.range.messages,
      chat.chat.entries,
      2,
    ).recordTags;
    const t = turns[0];
    const change =
      mode === "stale"
        ? { ...t, order: t.order.map((m) => ({ ...m, tag: "new" })) }
        : t;
    const announce = { ...base, kind: "turn", answer: null, turns: [change] };
    if (minor === 83) {
      emit({
        ...announce,
        bodies: {
          messages: [],
          events: [],
          recordTags: { messages: {}, events: {} },
        },
      });
      emit({ ...first, range: { ...first.range, recordTags: tags } });
      if (mode === "stale")
        emit({
          ...announce,
          bodies: {
            messages: [range.messages[0]],
            events: [],
            recordTags: {
              messages: { [range.messages[0].messageId]: "new" },
              events: {},
            },
          },
        });
    } else chat.stream.callbacks.onRange(first);
    vi.advanceTimersByTime(100);
    const asked = () => chat.asked().filter(([i]) => i < 4);
    expect(asked()).toEqual([
      [2, 3],
      [3, 3],
    ]);
    if (mode === "repeat") {
      const next = askAt(chat.stream, -1);
      // A second cut at the same place served no part of this request.
      // It cannot release the same continuation indefinitely.
      emit({
        ...first,
        range: {
          ...first.range,
          requestId: next.requestId,
          fromOrdinal: 3,
          rowIds: [],
          messages: [],
          events: [],
          recordTags: { messages: {}, events: {} },
          incompleteRowIds: [],
          truncatedAtOrdinal: 3,
        },
      });
    } else answer(false, false);
    stop();
    stop = watch();
    vi.advanceTimersByTime(120001);
    const active = activePosts(chat.state().transcriptWindow);
    stop();
    expect(asked()).toEqual([
      [2, 3],
      [3, 3],
    ]);
    expect(active).toEqual(mode === "ok" ? 2 : 1);
  },
);

const checkingCases = [false, true].flatMap((raised) =>
  ["complete", "cut", "lost", "refused", "unavailable"].flatMap((outcome) =>
    ["mounted", "unmounted", "evicted", "kept"].flatMap((mount) =>
      (raised && outcome === "cut" ? [2, 3] : [3]).map((held) => ({
        held,
        raised,
        outcome,
        mount,
      })),
    ),
  ),
);
it.each(checkingCases)(
  "keeps posts in progress on $outcome when $mount (raised $raised, held $held)",
  ({ raised, outcome, mount, held }) => {
    const chat = coldChat("focused", "bot", current, "posts");
    chat.prime(0, undefined);
    chat.chunk(0, 80);
    const watch = () => chat.state().watchCheckingPosts(0, ["u-0", "u-1"]);
    let release = watch();
    vi.advanceTimersByTime(100);
    expect(chat.asked()).toEqual([[2, 3]]);
    const drop = raised ? chat.state().holdTranscriptOrdinal(held) : null;
    if (mount === "unmounted") release();
    const firstPage = () => {
      if (outcome === "complete") chat.serve();
      if (outcome === "cut") chat.shortAnswer();
      else drop?.();
      if (outcome === "refused") chat.refused();
      if (outcome === "unavailable") chat.unavailable();
      if (outcome !== "complete" && outcome !== "cut") {
        chat.reconnect();
        chat.chunk(0, 80);
      }
    };
    firstPage();
    if (mount === "unmounted") release = watch();
    vi.advanceTimersByTime(100);
    if (outcome !== "complete") {
      expect(chat.asked().slice(1)).toEqual([
        outcome === "cut" ? [3, 3] : [2, 3],
      ]);
      chat.serve();
    }
    if (outcome === "cut") drop?.();
    const project = createActivityProjection();
    const { skeleton } = chat.state().transcriptWindow;
    const input = {
      skeleton,
      rows: indexRows(skeleton),
      turnEvents: new Map(),
      opened: new Set<string>(),
    };
    const active = () => {
      const [line] = project({
        ...input,
        checkingPosts: chat.state().transcriptWindow.checkingPosts,
      }).lines.values();
      return line.active;
    };
    const [fresh] = drawWorker(checkingPair(), []).lines.values();
    expect(fresh.active).toBe(2);
    const evict = () =>
      chat.store.setState(({ transcriptWindow }) => ({
        transcriptWindow: evictTranscriptWindowToBudget(
          transcriptWindow,
          0,
          null,
          [],
        ),
      }));
    if (mount === "evicted" || mount === "kept") {
      expect(active()).toBe(fresh.active);
      if (mount === "evicted") release();
      evict();
      expect(chat.state().transcriptWindow.records.messages.size).toBe(20);
      if (mount === "evicted") release = watch();
      vi.advanceTimersByTime(100);
    }
    expect(active()).toBe(fresh.active);
    expect(chat.asked()).toHaveLength(outcome === "complete" ? 1 : 2);
    release();
  },
);

it("reveals an offscreen checking post when the reader reaches its line without another read", () => {
  const chat = coldChat("focused", "bot", current, "posts");
  chat.prime(0, undefined);
  chat.chunk(0, 80);
  const release = chat.state().watchCheckingPosts(0, ["u-0"]);
  vi.advanceTimersByTime(100);
  chat.shortAnswer();
  const before = chat.state().transcriptWindow;
  vi.advanceTimersByTime(100);
  chat.serve();
  expect(chat.state().transcriptWindow).toBe(before);
  release();
  const stop = chat.state().watchCheckingPosts(1, ["u-1"]);
  vi.advanceTimersByTime(100);
  const { skeleton, checkingPosts } = chat.state().transcriptWindow;
  expect(checkingPosts).not.toBe(before.checkingPosts);
  const [line] = foldOutsideActivity({
    skeleton,
    checkingPosts,
    rows: indexRows(skeleton),
    turnEvents: new Map(),
    opened: new Set(),
  }).lines.values();
  expect(line.active).toBe(2);
  expect(chat.asked()).toEqual([
    [2, 3],
    [3, 3],
  ]);
  stop();
});

it("shows an ended delivery in progress when a late watch finds a checking post in an unloaded mixed row", () => {
  const originalDeliveryId = "original-delivery";
  const retryRowId = "retry-row";
  const source = outsideRow(priya(retryRowId, 0));
  if (source.message.kind !== "external")
    throw new Error("Expected an external arrival");
  const retry: typeof source = {
    ...source,
    message: {
      ...source.message,
      deliveryId: originalDeliveryId,
      ended: true,
    },
  };
  const transcript = hostChat(
    [
      retry,
      userMessage("boundary", 1),
      turn("answer", 2, [
        checkingPost(2, originalDeliveryId),
        post("failed", 2, retryRowId, {
          status: "failed",
          cause: "no_answer",
          dismissed: false,
        }),
        reply("send", 2, null),
      ]),
    ],
    () => false,
  );
  const skeleton = transcript.entries;
  // The old host supplied only the row id when the mixed post was read.
  const oldIndex = skeleton.map((entry) =>
    entry.outside?.kind === "arrival"
      ? { ...entry, outside: { ...entry.outside, deliveryId: undefined } }
      : entry,
  );
  expect(skeleton.some((entry) => entry.outside?.kind === "mixed")).toBe(true);
  const chat = coldChat("focused", "bot", current, null);
  const window: TranscriptWindow = {
    ...chat.state().transcriptWindow,
    skeleton: oldIndex,
    rowCount: skeleton.length,
    spans: [],
  };
  const search = checkingPostReads(() => undefined);
  const release = search.watch(0, [retryRowId]);
  const gap = search.next(window, window.epoch);
  if (!gap) throw new Error("Expected an unloaded mixed post");
  const response = hostAnswer(
    transcript,
    {
      requestId: "retry-delivery-post",
      epoch: window.epoch,
      fromOrdinal: gap.fromOrdinal,
      toOrdinal: gap.toOrdinal - 1,
      maxBytes: TRANSCRIPT_RANGE_MAX_BYTES,
    },
    window.epoch,
  );
  const next = search.accept(window, response.range, CHAT_ID, gap.toOrdinal);
  expect(next).toBe(window);
  const revealed = search.reveal(next, [originalDeliveryId]);
  const [line] = foldOutsideActivity({
    skeleton,
    checkingPosts: revealed.checkingPosts,
    rows: indexRows(skeleton),
    turnEvents: new Map(),
    opened: new Set(),
  }).lines.values();
  expect(line.counts).toEqual(["1 message", "1 in progress"]);
  release();
});

it.each(
  [64, 128, 256].flatMap((count) =>
    ["unrelated", "offscreen", "repeated", "watched"].map((target) => ({
      count,
      target,
    })),
  ),
)(
  "only revisits gaps for watched deliveries across $count pages ($target)",
  ({ count, target }) => {
    function postTarget(i: number): string {
      if (i === count - 1 || target === "watched") return "arrival";
      if (i === 0 || target === "unrelated") return "unrelated-" + String(i);
      return target === "repeated" ? "event-1" : "event-" + String(i);
    }
    const chat = coldChat("focused", "bot", current, []);
    chat.prime(0, undefined);
    chat.chunk(0, 80);
    const host = hostChat(
      [
        outsideRow(priya("arrival", 0)),
        ...Array.from({ length: count }, (_, i) => [
          i === 0
            ? userMessage("person-0", 1)
            : outsideRow(priya("event-" + String(i), 2 * i + 1)),
          turn("t-" + String(i), 2 * i + 2, [
            checkingPost(2 * i + 2, postTarget(i)),
            reply("send", 2 * i + 2, null),
          ]),
        ]).flat(),
      ],
      () => false,
    );
    const skeleton = host.entries;
    let window: TranscriptWindow = {
      ...chat.state().transcriptWindow,
      skeleton,
      rowCount: skeleton.length,
      spans: [],
    };
    const search = checkingPostReads(() => undefined);
    const release = search.watch(0, ["arrival"]);
    const project = createActivityProjection();
    const input = {
      skeleton,
      rows: indexRows(skeleton),
      turnEvents: new Map(),
      opened: new Set<string>(),
    };
    let currentDraw = project(input);
    let reads = 0;
    let publications = 0;
    for (let i = 0; i < count; i++) {
      const gap = search.next(window, 1);
      if (!gap) throw new Error("Expected another gap");
      const request = {
        requestId: String(i),
        epoch: window.epoch,
        fromOrdinal: gap.fromOrdinal,
        toOrdinal: gap.toOrdinal - 1,
        maxBytes: TRANSCRIPT_RANGE_MAX_BYTES,
      };
      const answer = hostAnswer(host, request, window.epoch);
      const next = search.accept(window, answer.range, CHAT_ID, gap.toOrdinal);
      if (next.checkingPosts !== window.checkingPosts && next.checkingPosts) {
        publications++;
        const spy = vi.spyOn(next.checkingPosts, "get");
        currentDraw = project({
          ...input,
          checkingPosts: next.checkingPosts,
        });
        reads += spy.mock.calls.length;
        spy.mockRestore();
      }
      window = next;
    }
    const [line] = currentDraw.lines.values();
    expect(line.active).toBe(1);
    expect(reads).toBe(count);
    expect(publications).toBe(1);
    release();
  },
);

it("keeps both checking posts when a lost read resumes with reused post and send IDs", () => {
  const { chat, answer, reopen } = postSearch(83);
  const watch = () => chat.state().watchCheckingPosts(0, ["u-0", "u-1"]);
  const asks = () => chat.asked().filter(([from]) => from < 4);
  let stop = watch();
  vi.advanceTimersByTime(100);
  answer(true, false);
  vi.advanceTimersByTime(100);
  expect(asks()).toEqual([
    [2, 3],
    [3, 3],
  ]);
  stop();
  chat.disconnect("reconnecting");
  connect(chat.stream);
  chat.stream.callbacks.onSubscribeAttempt?.();
  reopen();
  stop = watch();
  vi.advanceTimersByTime(1000);
  expect(asks()).toEqual([
    [2, 3],
    [3, 3],
    [3, 3],
  ]);
  answer(false, false);
  expect(activePosts(chat.state().transcriptWindow)).toBe(2);
  stop();
});
