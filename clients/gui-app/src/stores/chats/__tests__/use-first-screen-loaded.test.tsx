import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { useTranscriptOnScreen } from "../use-transcript-on-screen";
import { createPublishedChatSessionHandle } from "@/lib/chats/published-chat-session";
import {
  evictChatTabState,
  evictChatTabStateForChat,
} from "../chat-tab-state-cache";
import {
  noteShownTranscript,
  releaseHiddenScreens,
  rememberDrawnScreen,
} from "../drawn-screen";
import { model } from "./transcript-list-rows-fixtures";
import { transcriptListRows } from "../transcript-list-rows";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreApi } from "zustand";
import {
  createChatSessionStore,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";
import {
  transcriptIndexOf,
  type TranscriptIndex,
} from "@/stores/chats/transcript-window";
import type { ViewOpening } from "@/stores/chats/opening-screen";
import {
  canResumeTranscript,
  useFirstScreenLoaded,
  type FirstScreenView,
  type HeldRowsStanding,
} from "@/stores/chats/use-first-screen-loaded";
import { AT_THE_NEWEST } from "./background-transcript-fixtures";
import {
  answer,
  createHarness,
  fakeStreams,
  storeOptions,
  inIndex,
  oneRow,
  streamAt,
  viewsOf,
  type FakeStream,
  type Harness,
  type SnapshotFrame,
} from "./chat-transcript-views-harness";
import {
  answerAsk,
  answerLastAsk,
  askAt,
  chatOf,
  chatWithLongTexts,
  deliver,
  snapshotOf,
  weighing,
} from "./focused-exchange-chat-fixtures";
import {
  userMessage,
  hostTranscript,
  oldTurnOf,
  snapshot,
  hostAnswer,
  hostSkeleton,
  hostSnapshot,
  indexChanged,
  RUNNING_TURN_ROWS,
  runningTurnTranscript,
  type HostTranscript,
} from "./held-records-host-fixture";

const harnesses: Harness[] = [];

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "Date", "performance"],
  });
});

afterEach(() => {
  cleanup();
  for (const harness of harnesses.splice(0)) harness.handle.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A chat open in `index` with `chat`'s rows from `tailFromOrdinal` loaded. */
function opened(
  index: TranscriptIndex,
  chat: HostTranscript,
  tailFromOrdinal: number,
) {
  const harness = createHarness(index, true);
  harnesses.push(harness);
  const stream = streamAt(harness.session, 0);
  deliver(stream, index, chat, tailFromOrdinal);
  return { harness, stream };
}

function draw(harness: Harness, opening: ViewOpening) {
  const { store } = harness.handle;
  const index = transcriptIndexOf(store.getState().transcriptWindow);
  return drawView(store, { index, opening, replaces: false });
}

/** Detailed drawn from `store` in the place of the view on screen. */
function switchTo(store: StoreApi<ChatSessionState>) {
  return drawView(store, {
    index: "detailed",
    opening: AT_THE_NEWEST,
    replaces: true,
  });
}

function drawView(
  store: StoreApi<ChatSessionState>,
  view: Omit<FirstScreenView, "standing">,
) {
  const renders: boolean[] = [];
  const rendered = renderHook(
    ({ standing }: { readonly standing: HeldRowsStanding }) => {
      const loaded = useFirstScreenLoaded(store, { ...view, standing });
      renders.push(loaded);
      return loaded;
    },
    { initialProps: { standing: "current" } },
  );
  return { renders, ...rendered };
}

/** Answer each ask, and the one that follows it, while the hook is waiting. */
function answerWhileWaiting(
  stream: FakeStream,
  chat: HostTranscript,
  waiting: () => boolean,
): void {
  let answered = 0;
  while (waiting() && stream.ranges.length > answered) {
    answered = stream.ranges.length;
    act(() => answerLastAsk(stream, chat));
  }
}

/** Every ordinal an ask named, ascending; an ask's `toOrdinal` is its last. */
function askedOrdinals(stream: FakeStream): readonly number[] {
  const asked = new Set<number>();
  for (const { fromOrdinal, toOrdinal } of stream.ranges) {
    for (let at = fromOrdinal; at <= toOrdinal; at += 1) asked.add(at);
  }
  return [...asked].sort((left, right) => left - right);
}

describe("useFirstScreenLoaded", () => {
  function silentTail(positional: boolean): SnapshotFrame {
    const template = oldTurnOf(hostTranscript("none", 100));
    if (template.role !== "assistant")
      throw new Error("Expected assistant fixture");
    const tailMessages = Array.from({ length: 20 }, (_, at) => ({
      ...template,
      messageId: "work-" + at,
      turnId: "turn-" + at,
      startedAt: 100 + at,
      timestamp: 101 + at,
      blocks: [
        {
          type: "text" as const,
          blockId: "step-" + at,
          text: "internal",
          status: "completed" as const,
          timestamp: 101 + at,
          providerNotice: null,
        },
      ],
    }));
    const frame = snapshot({
      rowCount: 200,
      tailFromOrdinal: 180,
      tailMessages,
    });
    if (positional) return frame;
    const tail = {
      ...frame.snapshot.tail,
      rowIds: tailMessages.map((m) => "assistant:" + m.turnId),
    };
    return { ...frame, snapshot: { ...frame.snapshot, tail } };
  }

  function singleWindow(pool: boolean): Harness {
    if (!pool) return createHarness("detailed", false);
    const session = fakeStreams(true, null);
    return {
      handle: createChatSessionStore(storeOptions(session)),
      session,
      beside: fakeStreams(true, null),
    };
  }

  it.each([
    { positional: false, disconnect: false, pool: false },
    { positional: false, disconnect: true, pool: false },
    { positional: true, disconnect: false, pool: false },
    { positional: true, disconnect: true, pool: false },
    { positional: false, disconnect: false, pool: true },
    { positional: true, disconnect: true, pool: true },
  ])(
    "keeps Detailed until shared Focused rows arrive (positional $positional, disconnect $disconnect, pool $pool)",
    ({ positional, disconnect, pool }) => {
      const harness = singleWindow(pool);
      harnesses.push(harness);
      const stream = streamAt(harness.session, 0);
      answer(stream, silentTail(positional));
      const { result, rerender } = renderHook(
        (wanted: TranscriptIndex) =>
          useTranscriptOnScreen(harness.handle, wanted, null, {
            opening: AT_THE_NEWEST,
            newestFirst: false,
          }),
        { initialProps: "detailed" as TranscriptIndex },
      );
      expect(result.current).toMatchObject({ index: "detailed", loaded: true });
      rerender("focused");
      expect(result.current).toMatchObject({ index: "detailed", loaded: true });
      expect(stream.ranges).toHaveLength(1);
      act(() => {
        vi.advanceTimersByTime(3_500);
      });
      expect(result.current).toMatchObject({ index: "detailed", loaded: true });
      if (disconnect) {
        act(() =>
          stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
        );
        expect(result.current).toMatchObject({
          index: "detailed",
          loaded: true,
        });
      } else {
        act(() =>
          answerLastAsk(
            stream,
            chatOf(180, () => false),
          ),
        );
        expect(result.current).toMatchObject({
          index: "focused",
          loaded: true,
        });
      }
    },
  );

  it.each([false, true])(
    "reads above silent work before the first chunk and protects only the screen (heavy prefix %s)",
    (heavy) => {
      vi.stubGlobal("innerHeight", 844);
      const harness = createHarness("focused", true);
      harnesses.push(harness);
      const stream = streamAt(harness.session, 0);
      answer(stream, inIndex("focused", silentTail(false)));
      const { result } = draw(harness, AT_THE_NEWEST);
      expect(result.current).toBe(false);
      expect(stream.ranges).toHaveLength(1);
      expect(stream.ranges[0]).toMatchObject({
        fromOrdinal: 100,
        toOrdinal: 179,
      });
      const earlier = heavy
        ? chatWithLongTexts(180, (at) =>
            at >= 100 && at < 160 ? 200 * 1024 : 20,
          )
        : chatOf(180, () => false);
      act(() => answerLastAsk(stream, earlier));
      if (heavy) {
        expect(result.current).toBe(false);
        expect(stream.ranges[1]).toMatchObject({
          fromOrdinal: 160,
          toOrdinal: 179,
        });
        expect(
          harness.handle.store.getState().transcriptWindow.hydratedBytes,
        ).toBeLessThan(8 * 1024 * 1024);
        act(() => answerLastAsk(stream, earlier));
      }
      expect(stream.ranges).toHaveLength(heavy ? 2 : 1);
      expect(result.current).toBe(true);
      expect(
        harness.handle.store.getState().transcriptWindow.skeletonComplete,
      ).toBe(false);
    },
  );

  function firstFocusedPage(harness: Harness, visible: () => boolean) {
    return renderHook(
      () =>
        useTranscriptOnScreen(harness.handle, "focused", null, {
          opening: AT_THE_NEWEST,
          newestFirst: false,
          waitForFirstPage: true,
        }).loaded,
      {
        wrapper: ({ children }) => (
          <TabBodySelectedContext value={visible()}>
            {children}
          </TabBodySelectedContext>
        ),
      },
    );
  }

  it("leaves paging to the list when the second stream answers with a full index", () => {
    const harness = createHarness("detailed", true);
    harnesses.push(harness);
    const stream = streamAt(harness.session, 0);
    answer(stream, silentTail(false));
    const { result } = firstFocusedPage(harness, () => true);
    expect(result.current).toBe(false);
    act(() => answer(streamAt(harness.beside, 0), silentTail(false)));
    expect(result.current).toBe(true);
  });

  it.each([false, true])(
    "reads past silent work only when the first Focused page is visible (starts visible %s)",
    (visible) => {
      const harness = createHarness("detailed", true);
      harnesses.push(harness);
      const stream = streamAt(harness.session, 0);
      answer(stream, silentTail(false));
      let shown = visible;
      const { result, rerender } = firstFocusedPage(harness, () => shown);
      if (!shown) {
        expect(stream.ranges).toHaveLength(0);
        shown = true;
        rerender();
      }
      expect(result.current).toBe(false);
      expect(stream.ranges).toHaveLength(1);
      act(() =>
        answerLastAsk(
          stream,
          chatOf(180, () => false),
        ),
      );
      expect(result.current).toBe(true);
    },
  );

  it.each([true, false])(
    "accepts a complete first Focused page from a full window without asking for more (visible %s)",
    (shown) => {
      const { harness, stream } = opened(
        "detailed",
        chatOf(60, () => false),
        40,
      );
      const { result } = firstFocusedPage(harness, () => shown);
      expect(result.current).toBe(true);
      expect(stream.ranges).toHaveLength(0);
    },
  );

  it("withholds a Detailed mount with only its newest reply until the screen is drawn", () => {
    const chat = chatOf(60, () => false);
    const { harness, stream } = opened("detailed", chat, 59);
    const { result } = draw(harness, AT_THE_NEWEST);
    expect(result.current).toBe(false);
    expect(stream.ranges).toHaveLength(1);
    answerWhileWaiting(stream, chat, () => !result.current);
    expect(result.current).toBe(true);
  });

  it("waits for the rows of the screen above the newest one, then turns true on their answer", () => {
    const chat = chatOf(60, () => false);
    const { harness, stream } = opened("focused", chat, 59);

    const { result } = draw(harness, AT_THE_NEWEST);

    expect(result.current).toBe(false);
    expect(stream.ranges).not.toEqual([]);

    answerWhileWaiting(stream, chat, () => !result.current);

    // No timer has run: the answers alone turned it true.
    expect(result.current).toBe(true);
    // One ask for the screen, not one for each row nor the whole chat.
    const [screen] = stream.ranges;
    expect(screen.toOrdinal).toBe(58);
    expect(screen.fromOrdinal).toBeGreaterThanOrEqual(40);
  });

  it.each(["focused", "detailed"] as const)(
    "keeps the first %s screen covered past two seconds until its bodies arrive",
    (index) => {
      const chat = chatOf(60, () => false);
      const { harness, stream } = opened(index, chat, 59);
      const { result } = drawView(harness.handle.store, {
        index,
        opening: AT_THE_NEWEST,
        replaces: false,
        firstPresentation: true,
      });
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(result.current).toBe(false);
      answerWhileWaiting(stream, chat, () => !result.current);
      expect(result.current).toBe(true);
    },
  );

  it("does not expose holes at two seconds while the screen read is in flight", () => {
    const chat = chatOf(60, () => false);
    // An empty tail: the chat counts as loaded once the newest row is in.
    const { harness, stream } = opened("focused", chat, 60);
    const { result } = draw(harness, AT_THE_NEWEST);

    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(harness.handle.store.getState().snapshotLoaded).toBe(false);
    expect(result.current).toBe(false);

    const tailAsk = stream.ranges.at(-1);
    if (tailAsk === undefined) throw new Error("Expected the tail's ask");
    act(() =>
      stream.callbacks.onRange(
        hostAnswer(chat, { ...tailAsk, fromOrdinal: 59 }, tailAsk.epoch),
      ),
    );
    expect(harness.handle.store.getState().snapshotLoaded).toBe(true);

    act(() => {
      vi.advanceTimersByTime(1_999);
    });
    expect(result.current).toBe(false);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(false);
    answerWhileWaiting(stream, chat, () => !result.current);
    expect(result.current).toBe(true);
  });

  it.each(["focused", "detailed"] as const)(
    "draws the same %s tile's held screen on remount through repeated resets",
    (index) => {
      const chat = chatOf(60, () => false);
      const { harness, stream } = opened(index, chat, 40);
      const { store } = harness.handle;
      const window = store.getState().transcriptWindow;
      const identity = {
        tileInstanceId: "tile",
        epicId: "task",
        chatId: "chat",
      };
      if (!window.screenScope) throw new Error("Expected session identity");
      const rows = transcriptListRows({
        window,
        rendered: chat.entries.slice(40).map((e) => model(e.rowId)),
        oldHistory: null,
        splitLongTurns: true,
      });
      expect(rows.at(-1)?.kind).toBe("hydrated");
      rememberDrawnScreen({
        owner: window.screenScope,
        stream: window.screenStream,
        identity,
        rows,
        first: 54,
        last: 59,
        epoch: window.epoch,
        atEnd: true,
      });
      for (const epoch of [2, 3]) {
        act(() =>
          stream.callbacks.onIndexChanged(
            indexChanged({
              epoch,
              rowCount: 61,
              indexRevision: 1,
              changes: [{ type: "reindexed" }],
            }),
          ),
        );
        const warm = draw(harness, { ...AT_THE_NEWEST, identity });
        expect(warm.result.current).toBe(true);
        warm.unmount();
      }
      const cold = draw(harness, {
        ...AT_THE_NEWEST,
        identity: { ...identity, tileInstanceId: "other" },
      });
      act(() => {
        vi.advanceTimersByTime(2300);
      });
      expect(cold.result.current).toBe(false);
    },
  );

  it.each(["focused", "detailed"] as const)(
    "resumes only a revealed %s screen in the same pane while its rows are held",
    (index) => {
      const chat = chatOf(8, () => false);
      const { harness } = opened(index, chat, 0);
      const { store } = harness.handle;
      const window = store.getState().transcriptWindow;
      const owner = window.screenScope;
      if (!owner) throw new Error("Expected session identity");
      const identity = {
        tileInstanceId: "first",
        epicId: "task",
        chatId: "chat",
        hostId: "host",
      };
      const opening = { ...AT_THE_NEWEST, identity };
      const rows = transcriptListRows({
        window,
        rendered: chat.entries.map((entry) => model(entry.rowId)),
        oldHistory: null,
        splitLongTurns: true,
      });
      rememberDrawnScreen({
        owner,
        identity,
        rows,
        first: 1,
        last: 7,
        atEnd: true,
        epoch: window.epoch,
        stream: window.screenStream,
      });
      expect(canResumeTranscript(store, opening)).toBe(false);
      noteShownTranscript(owner, identity, store);
      expect(canResumeTranscript(store, opening)).toBe(true);
      expect(
        canResumeTranscript(store, {
          ...opening,
          identity: { ...identity, tileInstanceId: "second" },
        }),
      ).toBe(false);
      expect(
        canResumeTranscript(store, {
          ...opening,
          identity: { ...identity, hostId: "other" },
        }),
      ).toBe(false);
      releaseHiddenScreens(owner);
      expect(canResumeTranscript(store, opening)).toBe(false);
    },
  );

  it("forgets a published copy on close, access loss or a new session even with identical messages", () => {
    const identity = { tileInstanceId: "copy", epicId: "task", chatId: "chat" };
    const opening = { ...AT_THE_NEWEST, identity };
    const messages = [userMessage("first", 1)];
    const copy = () =>
      createPublishedChatSessionHandle({
        ...identity,
        ownerUserId: "owner",
        title: "Published",
        createdAt: 1,
        updatedAt: 2,
        conversion: {
          messages,
          events: [],
          unreadableCount: 0,
          settings: null,
        },
      }).store;
    const store = copy();
    noteShownTranscript(store.getState().messages, identity, store);
    expect(canResumeTranscript(store, opening)).toBe(true);
    expect(canResumeTranscript(copy(), opening)).toBe(false);
    evictChatTabState([identity.tileInstanceId]);
    expect(canResumeTranscript(store, opening)).toBe(false);
    noteShownTranscript(store.getState().messages, identity, store);
    evictChatTabStateForChat(identity);
    expect(canResumeTranscript(store, opening)).toBe(false);
  });

  it("does not let the timer expose an old host's missing Detailed bodies", () => {
    const chat = chatOf(60, () => false);
    const harness = createHarness("detailed", false);
    harnesses.push(harness);
    const stream = streamAt(harness.session, 0);
    deliver(stream, "detailed", chat, 59);
    const { result, rerender } = draw(harness, AT_THE_NEWEST);
    expect(harness.handle.store.getState().transcriptReadsSettled).toBe(true);
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(result.current).toBe(false);
    rerender({ standing: "behind" });
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(result.current).toBe(false);
    rerender({ standing: "current" });
    answerWhileWaiting(stream, chat, () => !result.current);
    expect(result.current).toBe(true);
  });

  it("rechecks the newest screen after a bodyless append to an unmounted chat", () => {
    const { harness, stream } = opened(
      "detailed",
      chatOf(10, () => false),
      0,
    );
    const window = harness.handle.store.getState().transcriptWindow;
    const identity = {
      tileInstanceId: "append",
      epicId: "task",
      chatId: "chat",
    };
    if (!window.screenScope) throw new Error("Expected session identity");
    const chat = chatOf(11, () => false);
    const rows = transcriptListRows({
      window,
      rendered: chat.entries.slice(0, 10).map((entry) => model(entry.rowId)),
      oldHistory: null,
      splitLongTurns: true,
    });
    rememberDrawnScreen({
      owner: window.screenScope,
      stream: window.screenStream,
      identity,
      rows,
      first: 2,
      last: 9,
      epoch: 1,
      atEnd: true,
    });
    act(() =>
      stream.callbacks.onIndexChanged(
        indexChanged({
          epoch: 1,
          rowCount: 11,
          indexRevision: 1,
          changes: [{ type: "appended", entries: [chat.entries[10]] }],
        }),
      ),
    );
    const { result } = draw(harness, { ...AT_THE_NEWEST, identity });
    expect(result.current).toBe(false);
    answerWhileWaiting(stream, chat, () => !result.current);
    expect(result.current).toBe(true);
  });

  it("neither asks nor waits for a worker's rows with no peer", () => {
    // Nineteen worker rows between the newest row and the ones before them.
    const chat = chatOf(40, (at) => at >= 20 && at < 39);
    const { harness, stream } = opened("focused", chat, 39);
    const { result } = draw(harness, AT_THE_NEWEST);

    expect(result.current).toBe(false);
    answerWhileWaiting(stream, chat, () => !result.current);

    expect(result.current).toBe(true);
    expect(stream.ranges[0].toOrdinal).toBe(19);
    expect(Math.max(...askedOrdinals(stream))).toBe(19);
  });

  describe.each(["focused", "detailed"] as const)(
    "ordinary saved places with the %s index",
    (index) => {
      const chat = chatOf(201, () => false);
      const tailFrom = chat.entries.length - 64;
      const frame = snapshotOf(chat, tailFrom);
      // What a place asks for changes only over the screen above the loaded
      // tail, so each of those is tried, and every fifth of the others.
      const places = chat.entries
        .map((_, ordinal) => ordinal)
        .filter(
          (ordinal) =>
            ordinal % 5 === 0 ||
            (ordinal >= tailFrom - 22 && ordinal <= tailFrom + 2),
        );
      const snapshot = inIndex(index, {
        ...frame,
        snapshot: {
          ...frame.snapshot,
          chatRole: { kind: "bot" },
          accessVerdict: { kind: "allowed" },
          publication: { kind: "published" },
        },
      });
      const chunk = hostSkeleton(chat, 1, {
        fromOrdinal: 0,
        toOrdinal: chat.entries.length,
      });

      function requests(minor: number, ordinal: number) {
        const session = fakeStreams(true, minor);
        const handle = createChatSessionStore({
          ...storeOptions(session),
          transcriptViews: {
            opensIn: "focused",
            streamClientFactory: fakeStreams(true, minor).factory,
          },
        });
        const stream = streamAt(session, 0);
        answer(stream, snapshot);
        stream.callbacks.onSkeletonChunk(chunk);
        const view = drawView(handle.store, {
          index: "focused",
          replaces: false,
          firstPresentation: true,
          borrowsFullIndex: index === "detailed",
          opening: {
            savedPlace: {
              mode: "free-scrolling",
              anchorMessageId: chat.entries[ordinal].rowId,
              anchorIndex: ordinal,
              offset: 0,
            },
            oldHistory: null,
          },
        });
        const ranges = stream.ranges.map(({ fromOrdinal, toOrdinal }) => [
          fromOrdinal,
          toOrdinal,
        ]);
        view.unmount();
        handle.dispose();
        return ranges;
      }

      it.each([844, 1440, 2160])(
        "asks for the same rows on 1.75 and 1.76 at height %i",
        (height) => {
          vi.stubGlobal("innerHeight", height);
          vi.stubGlobal("innerWidth", 390);
          const ranges = (minor: number) =>
            new Map(
              places.map((ordinal) => [ordinal, requests(minor, ordinal)]),
            );
          const previous = ranges(75);
          if (height === 844) expect(previous.get(95)).toEqual([[95, 114]]);
          expect(ranges(76)).toEqual(previous);
        },
      );
    },
  );

  it("waits for the screen that starts at a reading place", () => {
    const chat = chatOf(60, () => false);
    const { harness, stream } = opened("focused", chat, 59);
    const { result } = draw(harness, {
      ...AT_THE_NEWEST,
      savedPlace: {
        mode: "free-scrolling",
        anchorMessageId: "u-10",
        anchorIndex: null,
        offset: 0,
      },
    });

    expect(result.current).toBe(false);
    answerWhileWaiting(stream, chat, () => !result.current);

    expect(result.current).toBe(true);
    expect(stream.ranges[0].fromOrdinal).toBe(10);
    // The newest screen is further down, and is not waited for.
    expect(Math.max(...askedOrdinals(stream))).toBeLessThan(30);
  });

  it.each([true, false])(
    "keeps the Focused fold on a shared window while Detailed lacks earlier rows (pool %s)",
    (pool) => {
      const chat = chatOf(40, () => false);
      const harness = singleWindow(pool);
      harnesses.push(harness);
      const stream = streamAt(harness.session, 0);
      deliver(stream, "detailed", chat, 38);
      const folded: ViewOpening = {
        ...AT_THE_NEWEST,
        oldHistory: {
          version: 1,
          state: "folded",
          messageId: "u-38",
          at: chat.entries[38].createdAt,
        },
      };
      const { result, rerender } = renderHook(
        (wanted: TranscriptIndex) =>
          useTranscriptOnScreen(harness.handle, wanted, null, {
            opening: wanted === "focused" ? folded : AT_THE_NEWEST,
            newestFirst: false,
          }),
        { initialProps: "focused" as TranscriptIndex },
      );
      expect(result.current).toMatchObject({ index: "focused", loaded: true });
      act(() =>
        stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
      );
      rerender("detailed");
      act(() => {
        vi.advanceTimersByTime(3_500);
      });
      expect(result.current).toMatchObject({ index: "focused", loaded: true });
    },
  );

  it("neither asks nor waits for the rows a closed fold holds", () => {
    const chat = chatOf(40, () => false);
    const { harness, stream } = opened("focused", chat, 38);

    const { renders } = draw(harness, {
      ...AT_THE_NEWEST,
      oldHistory: {
        version: 1,
        state: "folded",
        messageId: "u-38",
        at: chat.entries[38].createdAt,
      },
    });

    expect(renders[0]).toBe(true);
    expect(stream.ranges).toEqual([]);
  });

  it("stays true when a row without a body arrives", () => {
    const grown = chatOf(11, () => false);
    const { harness, stream } = opened(
      "focused",
      chatOf(10, () => false),
      0,
    );
    const { result } = draw(harness, AT_THE_NEWEST);
    expect(result.current).toBe(true);

    act(() =>
      stream.callbacks.onIndexChanged(
        indexChanged({
          epoch: 1,
          rowCount: 11,
          indexRevision: 1,
          changes: [{ type: "appended", entries: [grown.entries[10]] }],
        }),
      ),
    );

    const state = harness.handle.store.getState();
    expect(state.transcriptWindow.rowCount).toBe(11);
    expect(state.messages.map(({ messageId }) => messageId)).not.toContain(
      "u-10",
    );
    expect(result.current).toBe(true);
  });
});

describe("useFirstScreenLoaded for a Detailed view that replaces another", () => {
  /** Sixty rows, each as tall by its bytes as a row is counted at most. */
  const chat = weighing(
    chatOf(60, () => false),
    () => 10_000,
  );

  /**
   * Focused on screen, 900 px tall, and Detailed's own window open beside it
   * with `frame` in. Twelve rows of 80 px fill that screen.
   */
  function beside(frame: SnapshotFrame) {
    vi.stubGlobal("innerHeight", 900);
    const harness = createHarness("focused", true);
    harnesses.push(harness);
    answer(streamAt(harness.session, 0), inIndex("focused", oneRow("mine", 1)));
    viewsOf(harness).open("detailed");
    const stream = streamAt(harness.beside, 0);
    answer(stream, frame);
    return { stream, store: viewsOf(harness).storeOf("detailed") };
  }

  function indexed(
    stream: FakeStream,
    host: HostTranscript,
    fromOrdinal: number,
    toOrdinal: number,
  ): void {
    stream.callbacks.onSkeletonChunk(
      hostSkeleton(host, 1, { fromOrdinal, toOrdinal }),
    );
  }

  /** The switch, with the rows from `tailFromOrdinal` in and the whole index. */
  function switched(tailFromOrdinal: number) {
    const { stream, store } = beside(snapshotOf(chat, tailFromOrdinal));
    indexed(stream, chat, 0, 60);
    const drawn = switchTo(store);
    return { stream, held: () => store.getState().heldReadOrdinals, ...drawn };
  }

  it("waits for a row for each 80 px, however tall the index says they are", () => {
    const { stream, result } = switched(49);

    expect(result.current).toBe(false);
    expect(askAt(stream, 0)).toMatchObject({ fromOrdinal: 48, toOrdinal: 48 });

    act(() => answerLastAsk(stream, chat));

    expect(result.current).toBe(true);
    expect(stream.ranges).toHaveLength(1);
  });

  it("counts a Focused view drawn from the full index by the rows' bytes", () => {
    // Six rows of 160 px fill the screen.
    const { stream, store } = beside(snapshotOf(chat, 54));
    indexed(stream, chat, 0, 60);

    const { renders } = drawView(store, {
      index: "focused",
      opening: AT_THE_NEWEST,
      replaces: true,
    });

    expect(renders[0]).toBe(true);
    expect(stream.ranges).toEqual([]);
  });

  it("is true at once where those rows are in, and asks for nothing", () => {
    const { stream, renders } = switched(48);

    expect(renders[0]).toBe(true);
    expect(stream.ranges).toEqual([]);
  });

  it("reads the missing rows in one ask", () => {
    const { stream, result } = switched(54);

    expect(stream.ranges).toHaveLength(1);
    expect(askAt(stream, 0)).toMatchObject({ fromOrdinal: 48, toOrdinal: 53 });

    act(() => answerLastAsk(stream, chat));

    expect(result.current).toBe(true);
    expect(stream.ranges).toHaveLength(1);
  });

  it("asks for the rows an answer left out, and waits for them", () => {
    const { stream, result } = switched(54);

    act(() =>
      answerAsk(stream, chat, { ...askAt(stream, 0), fromOrdinal: 51 }),
    );

    expect(result.current).toBe(false);
    expect(stream.ranges).toHaveLength(2);
    expect(askAt(stream, 1)).toMatchObject({ fromOrdinal: 48, toOrdinal: 50 });

    act(() => answerLastAsk(stream, chat));

    expect(result.current).toBe(true);
    expect(stream.ranges).toHaveLength(2);
  });

  it("neither passes nor asks before the index is whole, where rows are in", () => {
    const { stream, store } = beside(snapshotOf(chat, 54));
    const { result } = switchTo(store);
    act(() => indexed(stream, chat, 0, 56));

    expect(result.current).toBe(false);
    expect(stream.ranges).toEqual([]);

    act(() => indexed(stream, chat, 56, 60));

    expect(result.current).toBe(false);
    expect(stream.ranges).toHaveLength(1);
    expect(askAt(stream, 0)).toMatchObject({ fromOrdinal: 48, toOrdinal: 53 });
  });

  it("does not wait for the index where every row is in", () => {
    const { stream, store } = beside(snapshotOf(chat, 40));

    const { renders } = switchTo(store);

    expect(renders[0]).toBe(true);
    expect(stream.ranges).toEqual([]);
  });

  it.each<{ readonly opening: string; readonly at: ViewOpening }>([
    {
      opening: "at a saved place",
      at: {
        savedPlace: {
          mode: "free-scrolling",
          anchorMessageId: "u-45",
          anchorIndex: null,
          offset: 0,
        },
        oldHistory: null,
      },
    },
    {
      opening: "with an old conversation folded",
      at: {
        savedPlace: null,
        oldHistory: {
          version: 1,
          state: "folded",
          messageId: "u-10",
          at: chat.entries[10].createdAt,
        },
      },
    },
  ])("waits for the index where every row is in $opening", ({ at }) => {
    const { stream, store } = beside(snapshotOf(chat, 40));
    const { result } = drawView(store, {
      index: "detailed",
      opening: at,
      replaces: true,
    });
    act(() => indexed(stream, chat, 0, 56));
    expect(result.current).toBe(false);

    act(() => indexed(stream, chat, 56, 60));

    expect(result.current).toBe(true);
    expect(stream.ranges).toEqual([]);
  });

  it("does not ask again for rows on their way when the chat grows", () => {
    const { stream, result } = switched(54);
    expect(askAt(stream, 0)).toMatchObject({ fromOrdinal: 48, toOrdinal: 53 });
    const grown = weighing(
      chatOf(61, () => false),
      () => 10_000,
    );

    act(() =>
      stream.callbacks.onIndexChanged(
        indexChanged({
          epoch: 1,
          rowCount: 61,
          indexRevision: 1,
          changes: [{ type: "appended", entries: [grown.entries[60]] }],
        }),
      ),
    );
    expect(stream.ranges).toHaveLength(2);
    expect(askAt(stream, 1)).toMatchObject({ fromOrdinal: 60, toOrdinal: 60 });
    act(() => answerLastAsk(stream, grown));

    expect(result.current).toBe(false);
    expect(stream.ranges).toHaveLength(2);

    act(() => answerAsk(stream, grown, askAt(stream, 0)));

    expect(result.current).toBe(true);
    expect(stream.ranges).toHaveLength(2);
  });

  it("reads no rows between two places when the view opens at another one", () => {
    const { stream, store } = beside(snapshotOf(chat, 54));
    indexed(stream, chat, 0, 60);
    const openingAt = (ordinal: number): ViewOpening => ({
      savedPlace: {
        mode: "free-scrolling",
        anchorMessageId: chat.entries[ordinal].rowId,
        anchorIndex: ordinal,
        offset: 0,
      },
      oldHistory: null,
    });
    const { rerender } = renderHook(
      ({ opening }: { readonly opening: ViewOpening }) =>
        useFirstScreenLoaded(store, {
          index: "detailed",
          opening,
          replaces: true,
          standing: "current",
        }),
      { initialProps: { opening: openingAt(5) } },
    );
    expect(store.getState().heldReadOrdinals.at(0)).toBe(5);

    rerender({ opening: openingAt(30) });

    expect(store.getState().heldReadOrdinals.at(0)).toBe(30);
  });

  it("reads that one screen first where nothing is in", () => {
    const { stream, store } = beside(snapshotOf(chat, 60));
    const { result } = switchTo(store);

    act(() => indexed(stream, chat, 0, 60));

    expect(stream.ranges).toHaveLength(1);
    expect(askAt(stream, 0)).toMatchObject({ fromOrdinal: 48, toOrdinal: 59 });

    act(() => answerLastAsk(stream, chat));

    expect(result.current).toBe(true);
    expect(stream.ranges).toHaveLength(1);
  });

  it.each(["they are in", "the person switches back", "it is unmounted"])(
    "lets its rows go once %s",
    (end) => {
      const { stream, held, rerender, unmount } = switched(54);
      expect(held()).toContain(48);

      if (end === "they are in") act(() => answerLastAsk(stream, chat));
      else if (end === "it is unmounted") unmount();
      else rerender({ standing: "unknown" });

      expect(held()).toEqual([]);
    },
  );

  describe("in a running turn that one answer brings whole", () => {
    const host = runningTurnTranscript([]);
    const rowCount = host.rows.length;

    /** The switch once the six newest rows were loaded behind the other view. */
    function loadedBehind(chat: HostTranscript, screenHeightPx: number) {
      const { stream, store } = beside(hostSnapshot(chat, 1));
      const newest = Array.from({ length: 6 }, (_, at) => rowCount - 6 + at);
      const release = store.getState().holdTranscriptOrdinals(newest);
      indexed(stream, chat, 0, rowCount);
      expect(stream.ranges).toHaveLength(1);
      expect(askAt(stream, 0)).toMatchObject({ fromOrdinal: rowCount - 6 });
      answerLastAsk(stream, chat);
      release();
      stream.ranges.length = 0;
      vi.stubGlobal("innerHeight", screenHeightPx);
      return { stream, ...switchTo(store) };
    }

    it("ends at the turn the chat ends in", () => {
      expect(rowCount).toBe(RUNNING_TURN_ROWS.toOrdinal);
      expect(host.rows[RUNNING_TURN_ROWS.fromOrdinal].rowId).toContain("t-new");
    });

    it("is true at once for more of its rows than were loaded, and does not read it again", () => {
      const { stream, renders } = loadedBehind(host, 900);

      expect(renders[0]).toBe(true);
      expect(stream.ranges).toEqual([]);
    });

    it("reads only the rows before it", () => {
      const { stream, result } = loadedBehind(host, 1_160);

      expect(result.current).toBe(false);
      expect(stream.ranges).toHaveLength(1);
      expect(askAt(stream, 0)).toMatchObject({
        fromOrdinal: 39,
        toOrdinal: RUNNING_TURN_ROWS.fromOrdinal - 1,
      });

      act(() => answerLastAsk(stream, host));

      expect(result.current).toBe(true);
      expect(stream.ranges).toHaveLength(1);
    });

    it("reads it once more, and not once a row, where the list cannot draw some of its rows", () => {
      const withTodoLists = runningTurnTranscript([43, 47]);
      const { stream, result } = loadedBehind(withTodoLists, 900);

      expect(result.current).toBe(false);
      expect(stream.ranges).toHaveLength(1);
      expect(askAt(stream, 0)).toMatchObject({
        fromOrdinal: 43,
        toOrdinal: 47,
      });

      act(() => answerLastAsk(stream, withTodoLists));

      expect(result.current).toBe(true);
      expect(stream.ranges).toHaveLength(1);
    });

    it("reads it once, and no turn before it, where nothing is in", () => {
      const { stream, store } = beside(hostSnapshot(host, 1));
      const { result } = switchTo(store);

      act(() => indexed(stream, host, 0, rowCount));

      expect(stream.ranges).toHaveLength(1);
      expect(askAt(stream, 0)).toMatchObject({
        fromOrdinal: 42,
        toOrdinal: rowCount - 1,
      });

      act(() => answerLastAsk(stream, host));

      expect(result.current).toBe(true);
      expect(stream.ranges).toHaveLength(1);
    });
  });
});
