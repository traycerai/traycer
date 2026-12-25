import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
  answerLastAsk,
  chatOf,
  deliver,
  snapshotOf,
} from "./focused-exchange-chat-fixtures";
import { CHAT_ID, hostSkeleton, snapshot } from "./held-records-host-fixture";

interface Props {
  readonly handle: ChatSessionStoreHandle;
  readonly wanted: TranscriptIndex | null;
}

interface Drawn {
  readonly index: TranscriptIndex;
  readonly session: StoreApi<ChatSessionState>;
}

function draw(initial: Props, opening: ViewOpening) {
  const renders: Drawn[] = [];
  const rendered = renderHook(
    ({ handle, wanted }: Props) => {
      const drawn = useTranscriptOnScreen(handle, wanted, null, opening);
      renders.push(drawn);
      return drawn;
    },
    { initialProps: initial },
  );
  return { renders, ...rendered };
}

function answered(opensIn: TranscriptIndex): Harness {
  const harness = createHarness(opensIn, true);
  answer(streamAt(harness.session, 0), inIndex(opensIn, oneRow("mine", 1)));
  return harness;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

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
        answer(streamAt(harness.beside, 0), inIndex(to, oneRow("theirs", 1)));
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
    // The chat is on screen and has grown past the rows it holds.
    act(() => {
      streamAt(harness.session, 0).callbacks.onWindowedSnapshot(
        snapshot({ rowCount: 3, tailFromOrdinal: 3, tailMessages: [] }),
      );
    });
    expect(handle.store.getState().snapshotLoaded).toBe(true);
    expect(viewsOf(harness).ready("detailed")).toBe(false);

    rerender({ handle, wanted: "detailed" });

    expect(result.current.index).toBe("detailed");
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

  it("goes back to Focused after the session's Focused window went over to the full index", () => {
    const harness = answered("focused");
    const { handle } = harness;
    const { result, rerender } = draw(
      { handle, wanted: "focused" },
      AT_THE_NEWEST,
    );
    rerender({ handle, wanted: "detailed" });
    act(() => {
      answer(streamAt(harness.beside, 0), oneRow("theirs", 1));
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

  const AT_ROW_5: ViewOpening = {
    savedPlace: {
      mode: "free-scrolling",
      anchorMessageId: "u-5",
      anchorIndex: null,
      offset: 0,
    },
    oldHistory: null,
  };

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

  it("draws a chat that opens in Detailed at a saved place with its snapshot", () => {
    const harness = createHarness("detailed", true);
    const { handle } = harness;
    const { result } = draw({ handle, wanted: "detailed" }, AT_ROW_5);

    act(() =>
      deliver(
        streamAt(harness.session, 0),
        "detailed",
        chatOf(60, () => false),
        30,
      ),
    );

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
        AT_THE_NEWEST,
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
      streamAt(harness.beside, 0).callbacks.onWindowedSnapshot(
        oneRow("theirs", 1),
      );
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
          answer(streamAt(harness.beside, 0), oneRow("theirs", 1));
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
        vi.advanceTimersByTime(10_000);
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
        vi.advanceTimersByTime(1_999);
      });
      expect(result.current).toMatchObject({ index: "focused", loaded: true });
      expect(fresh.ranges.at(-1)).toMatchObject(asked);

      act(() => answerLastAsk(fresh, grown));

      expect(result.current).toMatchObject({ index: "detailed", loaded: true });
      handle.dispose();
    },
  );

  it("draws carried Focused rows in Focused on a handle without views, until its snapshot arrives", () => {
    const session = fakeStreams(true, null);
    const handle = createChatSessionStore(storeOptions(session));
    const carried = windowInIndex(emptyTranscriptWindow(), {
      ruleVersion: BOTS_VIEW_RULE_VERSION,
    });
    const { result } = renderHook(() =>
      useTranscriptOnScreen(handle, "detailed", carried, AT_THE_NEWEST),
    );
    expect(result.current.index).toBe("focused");

    act(() => {
      answer(streamAt(session, 0), oneRow("mine", 1));
    });

    expect(result.current.index).toBe("detailed");
    handle.dispose();
  });
});
