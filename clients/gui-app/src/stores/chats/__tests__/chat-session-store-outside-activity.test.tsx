import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import type { TranscriptIndex } from "@/stores/chats/transcript-window";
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
  chatOf,
  snapshotOf,
} from "./focused-exchange-chat-fixtures";
import { hostSkeleton } from "./held-records-host-fixture";
import { emitOpeningText } from "./opening-text-frames";

const handles: ChatSessionStoreHandle[] = [];
const current = CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  for (const handle of handles.splice(0)) handle.dispose();
  vi.useRealTimers();
});

function coldChat(
  index: TranscriptIndex,
  kind: "agent" | "bot",
  minor: number,
  mixed: readonly number[],
) {
  const session = fakeStreams(true, minor);
  const handle = createChatSessionStore({
    ...storeOptions(session),
    transcriptViews: {
      opensIn: index,
      streamClientFactory: fakeStreams(true, minor).factory,
    },
  });
  handles.push(handle);
  const stream = streamAt(session, 0);
  connect(stream);
  const base = chatOf(80, () => false);
  const entries = base.entries.map((entry, ordinal): RowSkeletonEntry => {
    if (minor < current) return entry;
    if (mixed.includes(ordinal))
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
  const frame = inIndex(index, snapshotOf(chat, entries.length));
  const snapshot = {
    ...frame,
    snapshot: { ...frame.snapshot, chatKind: kind, chatRole: { kind } },
  };
  const { callbacks } = stream;
  const chunk = (fromOrdinal: number, toOrdinal: number) =>
    callbacks.onSkeletonChunk(hostSkeleton(chat, 1, { fromOrdinal, toOrdinal }));
  const draw = () =>
    renderHook(() =>
      useFirstScreenLoaded(handle.store, {
        index,
        opening: AT_THE_NEWEST,
        standing: "current",
        replaces: false,
        firstPresentation: true,
      }),
    ).result;
  return {
    draw,
    chunk,
    live: () => callbacks.onWindowedSnapshot(snapshot),
    open: () => emitOpeningText(callbacks, snapshot, []),
    state: handle.store.getState,
    serve: () => answerLastAsk(stream, chat),
    asked: () =>
      stream.ranges.map(({ fromOrdinal, toOrdinal }) => [
        fromOrdinal,
        toOrdinal,
      ]),
  };
}

it.each([
  { index: "focused", kind: "bot" },
  { index: "detailed", kind: "agent" },
] satisfies { index: TranscriptIndex; kind: "bot" | "agent" }[])(
  "opens a bodyless $kind tail in $index without reading through the line",
  ({ index, kind }) => {
    const chat = coldChat(index, kind, current, []);
    chat.live();
    const loaded = chat.draw();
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
  const loaded = chat.draw();
  expect(loaded.current).toBe(false);
  expect(chat.asked()).toEqual([[22, 22]]);
  act(chat.serve);
  expect(chat.asked()).toEqual([[22, 22], [75, 75]]);
  act(chat.serve);
  expect(loaded.current).toBe(true);
});

it("reads a mixed opening row before paint and adopts it through a live restream", () => {
  const chat = coldChat("focused", "bot", current, [51]);
  chat.open();
  const loaded = chat.draw();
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
