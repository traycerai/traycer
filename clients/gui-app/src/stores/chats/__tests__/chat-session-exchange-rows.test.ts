import { afterEach, describe, expect, it, vi } from "vitest";
import type { TranscriptIndex } from "@/stores/chats/transcript-window";
import {
  answer,
  createHarness,
  oneRow,
  streamAt,
  viewsOf,
  type Harness,
} from "./chat-transcript-views-harness";
import {
  answerLastAsk,
  chatOf,
  deliver,
  WORKER,
} from "./focused-exchange-chat-fixtures";
import type { HostTranscript } from "./held-records-host-fixture";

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
