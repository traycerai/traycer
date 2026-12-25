import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptIndex } from "@/stores/chats/transcript-window";
import type { ViewOpening } from "@/stores/chats/opening-screen";
import { useFirstScreenLoaded } from "@/stores/chats/use-first-screen-loaded";
import { AT_THE_NEWEST } from "./background-transcript-fixtures";
import {
  createHarness,
  streamAt,
  type FakeStream,
  type Harness,
} from "./chat-transcript-views-harness";
import {
  answerLastAsk,
  chatOf,
  deliver,
} from "./focused-exchange-chat-fixtures";
import {
  hostAnswer,
  indexChanged,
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
  const renders: boolean[] = [];
  const rendered = renderHook(() => {
    const loaded = useFirstScreenLoaded(
      harness.handle.store,
      opening,
      false,
      true,
    );
    renders.push(loaded);
    return loaded;
  });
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
  it("is true at once for a Detailed window, and asks for nothing", () => {
    const { harness, stream } = opened(
      "detailed",
      chatOf(60, () => false),
      59,
    );

    const { renders } = draw(harness, AT_THE_NEWEST);

    expect(renders[0]).toBe(true);
    expect(stream.ranges).toEqual([]);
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

  it("stops waiting two seconds after the chat loaded", () => {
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
