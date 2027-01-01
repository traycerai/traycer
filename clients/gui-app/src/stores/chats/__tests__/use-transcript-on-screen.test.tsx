import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import type { StoreApi } from "zustand";
import {
  createChatSessionStore,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  emptyTranscriptWindow,
  windowInIndex,
  type TranscriptIndex,
} from "@/stores/chats/transcript-window";
import type { ViewOpening } from "@/stores/chats/opening-screen";
import { useTranscriptOnScreen } from "@/stores/chats/use-transcript-on-screen";
import {
  setCourierDetailedView,
  useCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import { AT_THE_NEWEST } from "./background-transcript-fixtures";
import {
  answer,
  createHarness,
  fakeStreams,
  inIndex,
  oneRow,
  other,
  storeOptions,
  streamAt,
  viewsOf,
  type Harness,
} from "./chat-transcript-views-harness";
import {
  answerAsk,
  answerLastAsk,
  askAt,
  chatOf,
  deliver,
  snapshotOf,
} from "./focused-exchange-chat-fixtures";
import {
  CHAT_ID,
  hostAnswer,
  hostSkeleton,
  indexChanged,
  snapshot,
} from "./held-records-host-fixture";
import { queuedPrompt } from "./reaction-store-harness";
import { pendingLocalSend } from "./unaccepted-local-send";

interface Props {
  readonly handle: ChatSessionStoreHandle;
  readonly wanted: TranscriptIndex | null;
}

interface Drawn {
  readonly index: TranscriptIndex;
  readonly session: StoreApi<ChatSessionState>;
  readonly loaded: boolean;
}

function draw(initial: Props, opening: ViewOpening) {
  return drawOn("a computer", initial, opening);
}

function drawOn(
  device: "a computer" | "a phone",
  initial: Props,
  opening: ViewOpening,
) {
  const newestFirst = device === "a phone";
  const renders: Drawn[] = [];
  const rendered = renderHook(
    ({ handle, wanted }: Props) => {
      const drawn = useTranscriptOnScreen(handle, wanted, null, {
        opening,
        newestFirst,
      });
      renders.push(drawn);
      return drawn;
    },
    { initialProps: initial },
  );
  return { renders, ...rendered };
}

const ONE_ROW = chatOf(1, () => false);

function answered(opensIn: TranscriptIndex): Harness {
  const harness = createHarness(opensIn, true);
  answer(streamAt(harness.session, 0), inIndex(opensIn, oneRow("mine", 1)));
  return harness;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const AT_ROW_5: ViewOpening = {
  savedPlace: {
    mode: "free-scrolling",
    anchorMessageId: "u-5",
    anchorIndex: null,
    offset: 0,
  },
  oldHistory: null,
};

describe("useTranscriptOnScreen", () => {
  it.each(["detailed", "focused"] as const)(
    "keeps the %s view until the other is ready, then moves index and session in one render",
    (from) => {
      const to = other(from);
      const harness = answered(from);
      const { handle } = harness;
      const { renders, result, rerender } = draw(
        { handle, wanted: from },
        AT_THE_NEWEST,
      );

      rerender({ handle, wanted: to });
      expect(result.current.index).toBe(from);
      expect(result.current.session).toBe(handle.store);

      act(() => {
        deliver(streamAt(harness.beside, 0), to, ONE_ROW, 0);
      });

      const target = viewsOf(harness).storeOf(to);
      expect(target).not.toBe(handle.store);
      expect(result.current.index).toBe(to);
      expect(result.current.session).toBe(target);
      for (const drawn of renders) {
        expect(drawn.session).toBe(
          drawn.index === from ? handle.store : target,
        );
      }
      handle.dispose();
    },
  );

  it("switches at once when one window serves both views", () => {
    const harness = createHarness("detailed", false);
    const { handle } = harness;
    answer(streamAt(harness.session, 0), oneRow("mine", 1));
    const { result, rerender } = draw(
      { handle, wanted: "focused" },
      AT_THE_NEWEST,
    );
    rerender({ handle, wanted: "detailed" });
    expect(result.current).toMatchObject({ index: "detailed", loaded: true });
    rerender({ handle, wanted: "focused" });
    expect(result.current).toMatchObject({ index: "focused", loaded: true });

    // The chat is on screen and has grown past the rows it holds.
    act(() => {
      streamAt(harness.session, 0).callbacks.onWindowedSnapshot(
        snapshot({ rowCount: 3, tailFromOrdinal: 3, tailMessages: [] }),
      );
    });
    expect(handle.store.getState().snapshotLoaded).toBe(true);
    expect(viewsOf(harness).ready("detailed")).toBe(false);

    rerender({ handle, wanted: "detailed" });

    expect(result.current).toMatchObject({ index: "focused", loaded: true });
    act(() =>
      deliver(
        streamAt(harness.session, 0),
        "detailed",
        chatOf(3, () => false),
        0,
      ),
    );
    expect(result.current).toMatchObject({ index: "detailed", loaded: true });
    expect(result.current.session).toBe(handle.store);
    handle.dispose();
  });

  it("draws the session's store in the wanted view on a handle without views", () => {
    const session = fakeStreams(true, null);
    const handle = createChatSessionStore(storeOptions(session));
    answer(streamAt(session, 0), oneRow("mine", 1));
    const { result, rerender } = draw(
      { handle, wanted: "detailed" },
      AT_THE_NEWEST,
    );

    rerender({ handle, wanted: "focused" });

    expect(result.current.index).toBe("focused");
    expect(result.current.session).toBe(handle.store);
    handle.dispose();
  });

  it("draws the wanted view at once for a new handle", () => {
    const first = answered("detailed");
    const second = answered("detailed");
    const { renders, rerender } = draw(
      {
        handle: first.handle,
        wanted: "detailed",
      },
      AT_THE_NEWEST,
    );
    const before = renders.length;

    rerender({ handle: second.handle, wanted: "focused" });

    expect(renders[before].index).toBe("focused");
    expect(renders.at(-1)?.index).toBe("focused");
    first.handle.dispose();
    second.handle.dispose();
  });

  it("draws Detailed from its own window, not from a session that went over to the Focused index", () => {
    const harness = answered("detailed");
    const { handle } = harness;
    const { result } = draw({ handle, wanted: "detailed" }, AT_THE_NEWEST);
    expect(result.current).toMatchObject({ index: "detailed", loaded: true });

    act(() => {
      streamAt(harness.session, 0).callbacks.onWindowedSnapshot(
        inIndex("focused", oneRow("converted", 2)),
      );
    });

    const detailed = viewsOf(harness).storeOf("detailed");
    expect(detailed).not.toBe(handle.store);
    expect(result.current).toMatchObject({ index: "detailed", loaded: false });
    expect(result.current.session).toBe(detailed);
    handle.dispose();
  });

  it("goes back to Focused after the session's Focused window went over to the full index", () => {
    const harness = answered("focused");
    const { handle } = harness;
    const { result, rerender } = draw(
      { handle, wanted: "focused" },
      AT_THE_NEWEST,
    );
    rerender({ handle, wanted: "detailed" });
    act(() => {
      deliver(streamAt(harness.beside, 0), "detailed", ONE_ROW, 0);
    });
    expect(result.current.index).toBe("detailed");

    act(() => {
      streamAt(harness.session, 0).callbacks.onWindowedSnapshot(
        oneRow("converted", 1),
      );
    });
    rerender({ handle, wanted: "focused" });

    expect(result.current.index).toBe("focused");
    expect(result.current.session).toBe(handle.store);
    handle.dispose();
  });

  it.each(["detailed", "focused"] as const)(
    "keeps the %s view until the saved place of the other has its rows",
    (from) => {
      const to = other(from);
      const chat = chatOf(60, () => false);
      const harness = createHarness(from, true);
      const { handle } = harness;
      deliver(streamAt(harness.session, 0), from, chat, 0);
      const { result, rerender } = draw({ handle, wanted: from }, AT_ROW_5);
      rerender({ handle, wanted: to });
      const beside = streamAt(harness.beside, 0);

      act(() => deliver(beside, to, chat, 30));

      // Its newest rows are here, and those it opens on are not.
      expect(viewsOf(harness).ready(to)).toBe(true);
      expect(result.current).toMatchObject({ index: from, loaded: true });
      expect(beside.ranges.at(-1)).toMatchObject({ fromOrdinal: 5 });

      act(() => answerLastAsk(beside, chat));

      expect(result.current).toMatchObject({ index: to, loaded: true });
      handle.dispose();
    },
  );

  it.each(["detailed", "focused"] as const)(
    "waits on a phone for the newest rows of a chat that opens, and for the place after a switch from %s",
    (from) => {
      const to = other(from);
      const chat = chatOf(60, () => false);
      const harness = createHarness(from, true);
      const { handle } = harness;
      const drawn = drawOn("a phone", { handle, wanted: from }, AT_ROW_5);

      act(() => deliver(streamAt(harness.session, 0), from, chat, 30));

      expect(drawn.result.current).toMatchObject({ index: from, loaded: true });

      drawn.rerender({ handle, wanted: to });
      const beside = streamAt(harness.beside, 0);
      act(() => deliver(beside, to, chat, 30));

      expect(drawn.result.current).toMatchObject({ index: from, loaded: true });

      act(() => answerLastAsk(beside, chat));

      expect(drawn.result.current).toMatchObject({ index: to, loaded: true });
      handle.dispose();
    },
  );

  it.each(["focused", "detailed"] as const)(
    "holds a narrow restored %s chat until the saved row has its body",
    (wanted) => {
      const chat = chatOf(60, () => false);
      const { session, handle } = createHarness(wanted, true);
      const opening: ViewOpening = {
        ...AT_ROW_5,
        savedPlace: {
          mode: "free-scrolling",
          anchorMessageId: "u-10",
          anchorIndex: 10,
          offset: 0,
        },
      };
      const { result } = renderHook(() =>
        useTranscriptOnScreen(handle, wanted, null, {
          opening,
          newestFirst: true,
          waitForFirstPage: true,
        }),
      );
      const stream = streamAt(session, 0);
      act(() => deliver(stream, wanted, chat, 30));
      expect(result.current.loaded).toBe(false);
      expect(stream.ranges.at(-1)).toMatchObject({ fromOrdinal: 10 });
      act(() => answerLastAsk(stream, chat));
      expect(result.current.loaded).toBe(true);
      handle.dispose();
    },
  );

  describe("when another computer takes over serving the chat", () => {
    const chat = chatOf(60, () => false);

    function takenOver() {
      const before = createHarness("detailed", true);
      const after = createHarness("detailed", true);
      const drawn = draw(
        { handle: before.handle, wanted: "detailed" },
        AT_ROW_5,
      );
      act(() => deliver(streamAt(before.session, 0), "detailed", chat, 0));
      expect(drawn.result.current.loaded).toBe(true);
      const stream = streamAt(after.session, 0);
      act(() => deliver(stream, "detailed", chat, 30));
      drawn.rerender({ handle: after.handle, wanted: "detailed" });
      onTestFinished(() => {
        before.handle.dispose();
        after.handle.dispose();
      });
      return { before, after, stream, ...drawn };
    }

    it("keeps the rows on screen until the new session has those it opens on", () => {
      const { before, after, stream, renders, result } = takenOver();
      expect(result.current.session).toBe(before.handle.store);
      expect(result.current.sendSession).toBe(after.handle.store);

      act(() => before.handle.dispose());
      expect(result.current.session).toBe(before.handle.store);

      act(() => answerLastAsk(stream, chat));
      expect(result.current).toMatchObject({ index: "detailed", loaded: true });
      expect(result.current.session).toBe(after.handle.store);
      const first = renders.findIndex(({ loaded }) => loaded);
      expect(renders.slice(first).every(({ loaded }) => loaded)).toBe(true);
    });

    it("stops waiting for a new session that never brings those rows", () => {
      vi.useFakeTimers();
      const { before, after, result } = takenOver();

      act(() => {
        vi.advanceTimersByTime(9_000);
      });
      expect(result.current.session).toBe(before.handle.store);
      act(() => {
        vi.advanceTimersByTime(2_000);
      });

      expect(result.current.session).toBe(after.handle.store);
      expect(result.current.loaded).toBe(false);
    });

    it("waits no longer for it when the view is switched meanwhile", () => {
      vi.useFakeTimers();
      const { before, after, result, rerender } = takenOver();
      act(() => {
        vi.advanceTimersByTime(9_000);
      });

      const asked = result.current.sendSession;
      rerender({ handle: after.handle, wanted: "focused" });
      act(() => deliver(streamAt(after.beside, 0), "focused", chat, 30));
      expect(result.current.sendSession).not.toBe(asked);
      expect(result.current.session).toBe(before.handle.store);
      act(() => {
        vi.advanceTimersByTime(2_000);
      });

      expect(result.current.session).not.toBe(before.handle.store);
    });

    it.each(["directly", "through the queue"] as const)(
      "lets go of the rows once a message sent meanwhile %s is saved",
      (way) => {
        const { before, after, result } = takenOver();
        const { messages } =
          before.handle.store.getState().transcriptWindow.records;
        const [record] = messages.values();
        const messageId = "sent-meanwhile";
        const sent = pendingLocalSend(
          { messageId, text: "Hello", timestamp: 1 },
          true,
        );
        act(() =>
          after.handle.store.setState(({ queue }) =>
            way === "directly"
              ? {
                  pendingUserMessages: [sent],
                }
              : {
                  queue: {
                    ...queue,
                    items: [
                      queuedPrompt({
                        messageId,
                        content: sent.content,
                        userId: "owner-1",
                        status: "pending",
                      }),
                    ],
                  },
                },
          ),
        );
        expect(result.current.session).toBe(before.handle.store);

        act(() =>
          after.handle.store.setState(({ transcriptWindow }) => ({
            transcriptWindow: {
              ...transcriptWindow,
              records: {
                ...transcriptWindow.records,
                messages: new Map([[messageId, record]]),
              },
            },
          })),
        );

        expect(result.current.session).toBe(after.handle.store);
        expect(result.current.loaded).toBe(false);
      },
    );

    it.each(["before", "after"] as const)(
      "lets go of the rows once the session %s says the person lost the task",
      (which) => {
        const taken = takenOver();

        act(() =>
          taken[which].handle.store.setState({
            accessVerdict: { kind: "refused", code: "task-denied" },
            accessVerdictEpoch: 1,
          }),
        );

        expect(taken.result.current.session).toBe(taken.after.handle.store);
        expect(taken.result.current.loaded).toBe(false);
      },
    );

    it("lets go of the rows when the new session is refused", () => {
      const { after, stream, result } = takenOver();

      act(() =>
        stream.callbacks.onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            signInVerdict: null,
            details: {
              code: "FORBIDDEN",
              reason: "No access",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
          },
          null,
          null,
        ),
      );

      expect(after.handle.store.getState().fatalClose).not.toBeNull();
      expect(result.current.session).toBe(after.handle.store);
    });
  });

  it("waits for the saved Detailed screen when the snapshot only covers the end", () => {
    const harness = createHarness("detailed", true);
    const { handle } = harness;
    const { result } = draw({ handle, wanted: "detailed" }, AT_ROW_5);

    const stream = streamAt(harness.session, 0);
    const chat = chatOf(60, () => false);
    act(() => deliver(stream, "detailed", chat, 30));
    expect(result.current).toMatchObject({ index: "detailed", loaded: false });
    act(() => answerLastAsk(stream, chat));
    expect(result.current).toMatchObject({ index: "detailed", loaded: true });
    handle.dispose();
  });

  it("keeps the old view's rows after the view control says the new one, then changes once", () => {
    const harness = answered("focused");
    const { handle } = harness;
    const renders: Array<Drawn & { readonly detailed: boolean }> = [];
    const { result } = renderHook(() => {
      const detailed = useCourierDetailedView(CHAT_ID);
      const drawn = useTranscriptOnScreen(
        handle,
        detailed ? "detailed" : "focused",
        null,
        { opening: AT_THE_NEWEST, newestFirst: false },
      );
      renders.push({ ...drawn, detailed });
      return { ...drawn, detailed };
    });
    expect(result.current.detailed).toBe(false);

    act(() => setCourierDetailedView(CHAT_ID, true));
    expect(result.current.detailed).toBe(true);
    expect(result.current.index).toBe("focused");
    expect(result.current.session).toBe(handle.store);

    // The other window has its snapshot but not yet its newest rows.
    act(() => {
      answer(
        streamAt(harness.beside, 0),
        snapshot({ rowCount: 1, tailFromOrdinal: 1, tailMessages: [] }),
      );
    });
    expect(result.current.session).toBe(handle.store);

    act(() => {
      deliver(streamAt(harness.beside, 0), "detailed", ONE_ROW, 0);
    });
    expect(result.current.session).toBe(viewsOf(harness).storeOf("detailed"));
    expect(result.current.session).not.toBe(handle.store);
    const changes = renders.filter(
      (drawn, at) => at > 0 && drawn.session !== renders[at - 1].session,
    );
    expect(changes).toHaveLength(1);
    handle.dispose();
  });

  it.each(["detailed", "focused"] as const)(
    "draws nothing while the view of a %s session is not known",
    (opensIn) => {
      const harness = answered(opensIn);
      const { handle } = harness;

      const { result } = draw({ handle, wanted: null }, AT_THE_NEWEST);

      expect(result.current.loaded).toBe(false);
      expect(harness.beside.opened).toHaveLength(0);
      handle.dispose();
    },
  );

  it.each(["detailed", "focused"] as const)(
    "keeps the %s view on screen while the wanted one is not known",
    (onScreen) => {
      // The session serves Focused, and Detailed has a window beside it.
      const harness = answered("focused");
      const { handle } = harness;
      const { result, rerender } = draw(
        { handle, wanted: "focused" },
        AT_THE_NEWEST,
      );
      rerender({ handle, wanted: onScreen });
      if (onScreen === "detailed") {
        act(() => {
          deliver(streamAt(harness.beside, 0), "detailed", ONE_ROW, 0);
        });
      }
      const { session } = result.current;
      const streams = harness.beside.opened.length;

      rerender({ handle, wanted: null });

      expect(result.current).toMatchObject({ index: onScreen, loaded: true });
      expect(result.current.session).toBe(session);
      expect(harness.beside.opened).toHaveLength(streams);
      handle.dispose();
    },
  );

  it.each([
    {
      stream: "held the newest rows of a chat that has grown since",
      opening: AT_THE_NEWEST,
      heldFrom: 0,
      rowCount: 100,
      tailFrom: 99,
      asked: { toOrdinal: 98 },
    },
    {
      stream: "never held the saved place",
      opening: AT_ROW_5,
      heldFrom: 30,
      rowCount: 60,
      tailFrom: 30,
      asked: { fromOrdinal: 5 },
    },
  ])(
    "waits for a fresh snapshot's rows where the ended stream $stream",
    ({ opening, heldFrom, rowCount, tailFrom, asked }) => {
      vi.useFakeTimers();
      const chat = chatOf(60, () => false);
      const harness = createHarness("focused", true);
      const { handle } = harness;
      deliver(streamAt(harness.session, 0), "focused", chat, 0);
      const { result, rerender } = draw({ handle, wanted: "focused" }, opening);
      act(() => {
        const endStream = viewsOf(harness).openBehind("detailed");
        deliver(streamAt(harness.beside, 0), "detailed", chat, heldFrom);
        endStream();
      });

      rerender({ handle, wanted: "detailed" });
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(harness.beside.opened).toHaveLength(2);
      expect(harness.beside.opened.flatMap(({ ranges }) => ranges)).toEqual([]);
      expect(result.current).toMatchObject({ index: "focused", loaded: true });

      const fresh = streamAt(harness.beside, 1);
      const grown = chatOf(rowCount, () => false);
      const frame = snapshotOf(grown, tailFrom);
      act(() => {
        answer(fresh, {
          ...frame,
          snapshot: { ...frame.snapshot, transcriptEpoch: 2 },
        });
        fresh.callbacks.onSkeletonChunk(
          hostSkeleton(grown, 2, { fromOrdinal: 0, toOrdinal: rowCount }),
        );
      });
      act(() => {
        vi.advanceTimersByTime(999);
      });
      expect(result.current).toMatchObject({ index: "focused", loaded: true });
      expect(fresh.ranges.at(-1)).toMatchObject(asked);

      act(() => answerLastAsk(fresh, grown));

      expect(result.current).toMatchObject({ index: "detailed", loaded: true });
      handle.dispose();
    },
  );

  const wait = (ms: number): void => {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  };

  /**
   * Focused on screen and Detailed asked for, whose stream had ended behind it
   * with its rows in, after the first 2 s wait.
   */
  function lateBehind(connection: "open" | "reconnecting") {
    vi.useFakeTimers();
    const chat = chatOf(60, () => false);
    const harness = createHarness("focused", true);
    const { handle } = harness;
    deliver(streamAt(harness.session, 0), "focused", chat, 0);
    const { result, rerender } = draw(
      { handle, wanted: "focused" },
      AT_THE_NEWEST,
    );
    act(() => {
      const endStream = viewsOf(harness).openBehind("detailed");
      deliver(streamAt(harness.beside, 0), "detailed", chat, 0);
      endStream();
    });

    act(() =>
      streamAt(harness.session, 0).callbacks.onConnectionStatus(
        connection,
        null,
        null,
        null,
      ),
    );

    rerender({ handle, wanted: "detailed" });
    wait(1_999);
    expect(result.current).toMatchObject({ index: "focused", loaded: true });

    wait(1);
    return { harness, handle, result };
  }

  it("keeps the current view until the late view has caught up", () => {
    const { harness, handle, result } = lateBehind("open");
    expect(result.current).toMatchObject({ index: "focused", loaded: true });
    const grown = chatOf(61, () => false);

    act(() => deliver(streamAt(harness.beside, 1), "detailed", grown, 0));

    expect(result.current).toMatchObject({ index: "detailed", loaded: true });
    expect(
      result.current.session
        .getState()
        .messages.map(({ messageId }) => messageId),
    ).toContain("u-60");
    handle.dispose();
  });

  it("takes the wanted view with the rows it holds where an ended stream gets no fresh snapshot in 2 s more", () => {
    const { handle, result } = lateBehind("open");

    wait(1_999);
    expect(result.current).toMatchObject({ index: "focused", loaded: true });

    wait(1);
    expect(result.current).toMatchObject({ index: "detailed", loaded: true });
    expect(
      result.current.session
        .getState()
        .messages.map(({ messageId }) => messageId),
    ).toContain("u-59");
    handle.dispose();
  });

  it("takes the wanted view with the rows it holds at once where no connection can bring others", () => {
    const { handle, result } = lateBehind("reconnecting");

    expect(result.current).toMatchObject({ index: "detailed", loaded: true });
    handle.dispose();
  });

  it("draws a late Focused view from the full index, though its own stream had ended behind it", () => {
    vi.useFakeTimers();
    const harness = createHarness("detailed", true);
    const { handle } = harness;
    const chat = chatOf(10, () => false);
    deliver(streamAt(harness.session, 0), "detailed", chat, 0);
    const { result, rerender } = draw(
      { handle, wanted: "detailed" },
      AT_THE_NEWEST,
    );
    act(() => viewsOf(harness).openBehind("focused")());
    expect(viewsOf(harness).behind("focused")).toBe(true);

    rerender({ handle, wanted: "focused" });
    wait(2_000);

    expect(result.current).toMatchObject({ index: "focused", loaded: true });
    expect(result.current.session).toBe(handle.store);
    handle.dispose();
  });

  describe("when the other view is late", () => {
    const chat = chatOf(10, () => false);
    const grown = chatOf(11, () => false);

    /** A chat drawn in `from`, the view its session opened in. */
    function drawnIn(from: TranscriptIndex) {
      vi.useFakeTimers();
      const harness = createHarness(from, true);
      deliver(streamAt(harness.session, 0), from, chat, 0);
      const drawn = draw(
        { handle: harness.handle, wanted: from },
        AT_THE_NEWEST,
      );
      const click = (wanted: TranscriptIndex): void => {
        drawn.rerender({ handle: harness.handle, wanted });
      };
      return { harness, handle: harness.handle, click, ...drawn };
    }

    /**
     * Both views loaded and `from` on screen, then the other one grows by a row
     * without its body, whose request is on its way.
     */
    function grownBehind(from: TranscriptIndex) {
      const run = drawnIn(from);
      const to = other(from);
      run.click(to);
      const beside = streamAt(run.harness.beside, 0);
      act(() => deliver(beside, to, chat, 0));
      expect(run.result.current).toMatchObject({ index: to, loaded: true });
      run.click(from);
      expect(run.result.current).toMatchObject({ index: from, loaded: true });
      act(() => {
        beside.callbacks.onIndexChanged(
          indexChanged({
            epoch: 1,
            rowCount: 11,
            indexRevision: 1,
            changes: [{ type: "appended", entries: [grown.entries[10]] }],
          }),
        );
      });
      expect(beside.ranges).toHaveLength(1);
      expect(askAt(beside, 0)).toMatchObject({ toOrdinal: 10 });
      return { ...run, to, beside };
    }

    it.each(["detailed", "focused"] as const)(
      "keeps readable rows from %s when the other stream never answers",
      (from) => {
        const to = other(from);
        const { harness, handle, click, result } = drawnIn(from);

        click(to);
        wait(1_999);
        expect(result.current).toMatchObject({ index: from, loaded: true });

        wait(1);
        // The full index holds the rows of Focused too, and none the other way.
        expect(result.current).toMatchObject({
          index: "focused",
          loaded: true,
        });
        expect(result.current.session).toBe(handle.store);

        act(() => deliver(streamAt(harness.beside, 0), to, chat, 0));
        expect(result.current).toMatchObject({ index: to, loaded: true });
        expect(result.current.session).toBe(viewsOf(harness).storeOf(to));
        handle.dispose();
      },
    );

    it("does not borrow Detailed readiness for a missing Focused place in the same window", () => {
      vi.useFakeTimers();
      const harness = createHarness("detailed", true);
      const { handle } = harness;
      const history = chatOf(60, () => false);
      deliver(streamAt(harness.session, 0), "detailed", history, 30);
      const { result, rerender } = renderHook(
        (wanted: TranscriptIndex) =>
          useTranscriptOnScreen(handle, wanted, null, {
            opening: wanted === "focused" ? AT_ROW_5 : AT_THE_NEWEST,
            newestFirst: false,
          }),
        { initialProps: "detailed" as TranscriptIndex },
      );
      expect(result.current.loaded).toBe(true);
      rerender("focused");
      wait(2_000);
      expect(result.current).toMatchObject({ index: "detailed", loaded: true });
      expect(streamAt(harness.session, 0).ranges).toEqual([]);

      act(() => deliver(streamAt(harness.beside, 0), "focused", history, 0));
      expect(result.current).toMatchObject({ index: "focused", loaded: true });
      handle.dispose();
    });

    it("keeps Focused on the full index's rows until its own window has the screen", () => {
      const { harness, handle, click, result, renders } = drawnIn("detailed");
      click("focused");
      wait(2_000);
      expect(result.current).toMatchObject({ index: "focused", loaded: true });
      const beside = streamAt(harness.beside, 0);
      const before = renders.length;

      act(() => deliver(beside, "focused", chat, 9));

      const own = viewsOf(harness).storeOf("focused");
      expect(own).not.toBe(handle.store);
      expect(result.current).toMatchObject({ index: "focused", loaded: true });
      expect(result.current.session).toBe(handle.store);
      expect(askAt(beside, -1)).toMatchObject({ toOrdinal: 8 });

      const main = streamAt(harness.session, 0);
      act(() =>
        main.callbacks.onConnectionStatus("reconnecting", null, null, null),
      );
      wait(2_001);
      expect(result.current.session).toBe(handle.store);
      act(() => main.callbacks.onConnectionStatus("open", null, null, null));
      act(() => answerLastAsk(beside, chat));

      expect(result.current.session).toBe(own);
      const after = renders.slice(before);
      expect(after.every(({ index }) => index === "focused")).toBe(true);
      expect(after.every(({ loaded }) => loaded)).toBe(true);
      handle.dispose();
    });

    it("waits for the screen of a late Detailed view, not only its newest row", () => {
      const { harness, handle, click, result } = drawnIn("focused");
      click("detailed");
      wait(2_000);
      const beside = streamAt(harness.beside, 0);

      act(() => deliver(beside, "detailed", chat, 9));

      expect(result.current).toMatchObject({
        index: "focused",
        loaded: true,
      });
      expect(askAt(beside, -1)).toMatchObject({ toOrdinal: 8 });

      act(() => answerLastAsk(beside, chat));

      expect(result.current).toMatchObject({ index: "detailed", loaded: true });
      handle.dispose();
    });

    it.each(["detailed", "focused"] as const)(
      "asks once more from %s for the newest row, and takes the first answer still",
      (from) => {
        const to = other(from);
        const { harness, handle, click, result } = drawnIn(from);
        click(to);
        const beside = streamAt(harness.beside, 0);
        act(() => deliver(beside, to, chat, 10));
        const asked = beside.ranges.length;
        const first = askAt(beside, -1);
        expect(first.toOrdinal).toBe(9);

        wait(1_999);
        expect(result.current).toMatchObject({ index: from, loaded: true });
        expect(beside.ranges).toHaveLength(asked);

        wait(1);
        expect(result.current).toMatchObject({
          index: "focused",
          loaded: true,
        });
        expect(beside.ranges).toHaveLength(asked + 1);
        expect(askAt(beside, -1).toOrdinal).toBe(9);

        act(() => answerAsk(beside, chat, first));
        expect(result.current).toMatchObject({ index: to, loaded: true });
        handle.dispose();
      },
    );

    it.each(["detailed", "focused"] as const)(
      "asks again from %s for a grown row whose answer never came",
      (from) => {
        const { handle, click, result, to, beside } = grownBehind(from);

        click(to);
        wait(1_999);
        expect(result.current).toMatchObject({ index: from, loaded: true });
        expect(beside.ranges).toHaveLength(1);

        wait(1);
        expect(result.current).toMatchObject({ index: from, loaded: true });
        expect(beside.ranges).toHaveLength(2);
        expect(askAt(beside, 1)).toMatchObject({ toOrdinal: 10 });
        handle.dispose();
      },
    );

    it.each(["detailed", "focused"] as const)(
      "asks again from %s for a row the host answered as incomplete",
      (from) => {
        const { handle, click, result, to, beside } = grownBehind(from);
        const whole = hostAnswer(grown, askAt(beside, 0), 1);
        act(() => {
          beside.callbacks.onRange({
            ...whole,
            range: {
              ...whole.range,
              messages: [],
              incompleteRowIds: [...whole.range.rowIds],
            },
          });
        });
        const before = beside.ranges.length;

        click(to);
        wait(1_999);
        expect(result.current).toMatchObject({ index: from, loaded: true });
        expect(beside.ranges).toHaveLength(before);

        wait(1);
        expect(result.current.index).toBe(to);
        expect(beside.ranges).toHaveLength(before + 1);
        expect(askAt(beside, -1)).toMatchObject({ toOrdinal: 10 });
        handle.dispose();
      },
    );

    it.each(["detailed", "focused"] as const)(
      "changes nothing for a person back on %s within 2 s",
      (from) => {
        const { handle, click, result, to, beside } = grownBehind(from);

        click(to);
        wait(1_000);
        click(from);
        wait(10_000);

        expect(result.current).toMatchObject({ index: from, loaded: true });
        expect(beside.ranges).toHaveLength(1);
        handle.dispose();
      },
    );
  });

  it("draws carried Focused rows in Focused on a handle without views, until its snapshot arrives", () => {
    const session = fakeStreams(true, null);
    const handle = createChatSessionStore(storeOptions(session));
    const carried = windowInIndex(emptyTranscriptWindow(), {
      ruleVersion: BOTS_VIEW_RULE_VERSION,
    });
    const { result } = renderHook(() =>
      useTranscriptOnScreen(handle, "detailed", carried, {
        opening: AT_THE_NEWEST,
        newestFirst: false,
      }),
    );
    expect(result.current.index).toBe("focused");

    act(() => {
      answer(streamAt(session, 0), oneRow("mine", 1));
    });

    expect(result.current.index).toBe("detailed");
    handle.dispose();
  });
});

describe("useTranscriptOnScreen where no stream can bring the view asked for", () => {
  const chat = chatOf(10, () => false);
  /** Closed for good, and away from a computer that does not come back. */
  const LOST = ["closed", "reconnecting"] as const;

  function wait(ms: number): void {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }

  function connection(
    harness: Harness,
    status: "open" | (typeof LOST)[number],
  ): void {
    act(() =>
      streamAt(harness.session, 0).callbacks.onConnectionStatus(
        status,
        status === "closed"
          ? {
              kind: "fatalError",
              signInVerdict: null,
              details: {
                code: "CHAT_NOT_VISIBLE",
                reason: "Chat is not visible",
                incompatibleMethods: null,
                upgradeGuidance: null,
              },
            }
          : null,
        null,
        null,
      ),
    );
  }

  /**
   * A chat whose stream answers whether the host has a Focused index only while
   * it is connected, as the app's own does.
   */
  function negotiatingHarness(opensIn: TranscriptIndex): Harness {
    const session = fakeStreams(true, null);
    const beside = fakeStreams(true, null);
    const handle = createChatSessionStore({
      ...storeOptions(session),
      streamClientFactory: (epicId, chatId, callbacks) => {
        let connected = false;
        const client = session.factory(epicId, chatId, {
          ...callbacks,
          onConnectionStatus: (status, ...rest) => {
            connected = status === "open";
            callbacks.onConnectionStatus(status, ...rest);
          },
        });
        return {
          ...client,
          focusedIndexProtocolSupported: () => connected,
        };
      },
      transcriptViews: { opensIn, streamClientFactory: beside.factory },
    });
    return { handle, session, beside };
  }

  /** `opensIn` on screen, its session sent the rows from `tailFrom` down. */
  function onScreenIn(
    harness: Harness,
    opensIn: TranscriptIndex,
    tailFrom: number,
  ) {
    vi.useFakeTimers();
    deliver(streamAt(harness.session, 0), opensIn, chat, tailFrom);
    const drawn = draw(
      { handle: harness.handle, wanted: opensIn },
      AT_THE_NEWEST,
    );
    const press = (wanted: TranscriptIndex): void => {
      drawn.rerender({ handle: harness.handle, wanted });
    };
    return { ...drawn, press };
  }

  /** `index` is drawn from the press on, with no loading state, and stays. */
  function expectDrawn(
    run: { readonly renders: readonly Drawn[] },
    since: number,
    index: TranscriptIndex,
  ): void {
    wait(60_000);
    const drawn = run.renders.slice(since);
    expect(drawn.at(-1)).toMatchObject({ index, loaded: true });
    expect(drawn.filter((render) => !render.loaded)).toEqual([]);
  }

  it.each(LOST)(
    "keeps Focused on screen for Detailed, never opened, while %s",
    (status) => {
      const harness = negotiatingHarness("focused");
      const run = onScreenIn(harness, "focused", 0);
      connection(harness, status);
      const since = run.renders.length;

      run.press("detailed");

      expectDrawn(run, since, "focused");
      run.press("focused");
      expectDrawn(run, since, "focused");
      harness.handle.dispose();
    },
  );

  it.each(LOST)(
    "draws Focused at once from the full index, never opened, while %s",
    (status) => {
      const harness = negotiatingHarness("detailed");
      const run = onScreenIn(harness, "detailed", 0);
      connection(harness, status);
      const since = run.renders.length;

      run.press("focused");

      expect(run.result.current).toMatchObject({
        index: "focused",
        loaded: true,
        session: harness.handle.store,
      });
      expectDrawn(run, since, "focused");
      run.press("detailed");
      expectDrawn(run, run.renders.length - 1, "detailed");
      harness.handle.dispose();
    },
  );

  it.each(LOST)(
    "keeps Detailed where the rows held lack the screen Focused opens on, while %s",
    (status) => {
      const harness = negotiatingHarness("detailed");
      const run = onScreenIn(harness, "detailed", 9);
      expect(run.result.current.loaded).toBe(false);
      connection(harness, status);
      wait(2_000);
      expect(run.result.current).toMatchObject({
        index: "detailed",
        loaded: true,
      });
      const since = run.renders.length;

      run.press("focused");

      expectDrawn(run, since, "detailed");
      harness.handle.dispose();
    },
  );

  it.each(LOST)(
    "falls back to held Focused rows from the full index without the saved place, while %s",
    (status) => {
      vi.useFakeTimers();
      const harness = createHarness("detailed", false);
      const { handle } = harness;
      deliver(streamAt(harness.session, 0), "detailed", chat, 9);
      const run = draw({ handle, wanted: "focused" }, AT_ROW_5);
      wait(2_000);
      expect(run.result.current).toMatchObject({
        index: "focused",
        loaded: false,
      });

      connection(harness, status);

      expectDrawn(run, run.renders.length - 1, "focused");
      handle.dispose();
    },
  );

  it.each(LOST)(
    "opens a chat in Focused from the full index, though its saved place's rows are not held, while %s",
    (status) => {
      vi.useFakeTimers();
      const harness = negotiatingHarness("detailed");
      const { handle } = harness;
      deliver(streamAt(harness.session, 0), "detailed", chat, 9);
      connection(harness, status);

      const run = draw({ handle, wanted: "focused" }, AT_ROW_5);

      expectDrawn(run, 0, "focused");
      handle.dispose();
    },
  );

  it.each(LOST)(
    "never leaves the rows on screen if the host is first reported %s after the switch deadline",
    (status) => {
      const harness = negotiatingHarness("focused");
      const run = onScreenIn(harness, "focused", 0);
      const since = run.renders.length;
      run.press("detailed");
      wait(3_500);
      connection(harness, status);

      expectDrawn(run, since, "focused");
      expect(
        run.renders.slice(since).every((drawn) => drawn.index === "focused"),
      ).toBe(true);
      harness.handle.dispose();
    },
  );

  it.each(LOST)(
    "keeps the current rows if a partial Detailed screen stops loading while %s",
    (status) => {
      const harness = negotiatingHarness("focused");
      const run = onScreenIn(harness, "focused", 0);
      const since = run.renders.length;
      run.press("detailed");
      act(() => deliver(streamAt(harness.beside, 0), "detailed", chat, 9));
      wait(3_500);
      connection(harness, status);
      expectDrawn(run, since, "focused");
      harness.handle.dispose();
    },
  );

  it.each(LOST)(
    "draws Focused from the full index where its window got no snapshot before it is %s",
    (status) => {
      const harness = negotiatingHarness("detailed");
      const run = onScreenIn(harness, "detailed", 0);
      run.press("focused");
      wait(500);
      expect(harness.beside.opened).toHaveLength(1);

      connection(harness, status);

      expectDrawn(run, run.renders.length - 1, "focused");
      harness.handle.dispose();
    },
  );

  it("keeps the view on screen where the other one's stream cannot be built", () => {
    const session = fakeStreams(true, null);
    const handle = createChatSessionStore({
      ...storeOptions(session),
      transcriptViews: {
        opensIn: "focused",
        streamClientFactory: () => {
          throw new Error("no stream");
        },
      },
    });
    const harness = { handle, session, beside: fakeStreams(true, null) };
    const run = onScreenIn(harness, "focused", 0);
    const since = run.renders.length;

    run.press("detailed");

    expectDrawn(run, since, "focused");
    handle.dispose();
  });

  it("keeps the view on screen where the other one's stream closes again once reopened", async () => {
    const harness = createHarness("focused", true);
    const run = onScreenIn(harness, "focused", 0);
    run.press("detailed");
    const close = async (): Promise<void> => {
      await act(async () => {
        streamAt(harness.beside, -1).callbacks.onConnectionStatus(
          "closed",
          null,
          null,
          null,
        );
        await Promise.resolve();
      });
    };
    await close();
    expect(harness.beside.opened).toHaveLength(2);
    const since = run.renders.length;

    await close();

    expectDrawn(run, since, "focused");
    harness.handle.dispose();
  });

  it("takes the view asked for once the connection is back", () => {
    const harness = createHarness("focused", true);
    const run = onScreenIn(harness, "focused", 0);
    connection(harness, "reconnecting");
    run.press("detailed");
    wait(60_000);

    connection(harness, "open");
    act(() => deliver(streamAt(harness.beside, 0), "detailed", chat, 0));

    expect(run.result.current).toMatchObject({
      index: "detailed",
      loaded: true,
      session: viewsOf(harness).storeOf("detailed"),
    });
    harness.handle.dispose();
  });
});
