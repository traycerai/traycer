import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { BUDGET_PLANE_IDS } from "@traycer-clients/shared/replica-runtime";
import { CHAT_WINDOWS_SOFT_LIMIT_BYTES } from "@/stores/replica-memory/budget-limits";
import { chatHolderId } from "@/stores/replica-memory/chat-window-budget";
import { getProcessMemoryRuntime } from "@/stores/replica-memory/process-memory-accountant";
import {
  isOrdinalSeated,
  type TranscriptIndex,
} from "@/stores/chats/transcript-window";
import {
  answer,
  createHarness,
  inIndex,
  streamAt,
  type FakeStream,
  type Harness,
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
  hostAnswer,
  indexChanged,
  type HostTranscript,
} from "./held-records-host-fixture";

/** The pages of older rows a Focused window reads behind the person. */

const MIB = 1024 * 1024;
const LIMIT = 4 * MIB;

const harnesses: Harness[] = [];

afterEach(() => {
  for (const harness of harnesses.splice(0)) harness.handle.dispose();
  vi.useRealTimers();
});

/** A chat open on `chat` in `index`, its rows from `tailFrom` on loaded. */
function opened(
  index: TranscriptIndex,
  chat: HostTranscript,
  tailFrom: number,
) {
  const harness = createHarness(index, true);
  harnesses.push(harness);
  const stream = streamAt(harness.session, 0);
  deliver(stream, index, chat, tailFrom);
  const state = () => harness.handle.store.getState();
  // One caller's read: it goes on once a page of its own has been asked for.
  let continues = false;
  return {
    stream,
    state,
    read: () => {
      const result = state().readOlderFocusedRows(LIMIT, continues);
      if (result === "asked") continues = true;
      return result;
    },
    loaded: () =>
      chat.entries.flatMap((_entry, ordinal) =>
        isOrdinalSeated(state().transcriptWindow, ordinal) ? [ordinal] : [],
      ),
  };
}

const rowsFrom = (from: number, to: number): number[] =>
  Array.from({ length: to - from }, (_, at) => from + at);

/** Reads and answers pages until the store asks for no more. */
function readToTheEnd(
  chat: HostTranscript,
  stream: FakeStream,
  read: () => string,
): string {
  for (let page = 0; page < chat.rows.length; page += 1) {
    const asked = stream.ranges.length;
    const answerOfRead = read();
    if (answerOfRead !== "asked") return answerOfRead;
    expect(stream.ranges).toHaveLength(asked + 1);
    expect(read()).toBe("waiting");
    expect(stream.ranges).toHaveLength(asked + 1);
    answerLastAsk(stream, chat);
  }
  return "asked";
}

/** Eighty rows of 100,000 bytes, the newest ten loaded. */
function longFocusedChat() {
  const chat = weighing(
    chatOf(80, () => false),
    () => 100_000,
  );
  return { chat, ...opened("focused", chat, 70) };
}

/** As `longFocusedChat`, with rows so heavy that no two pages join into one. */
function pagesApart() {
  const chat = weighing(
    chatWithLongTexts(80, () => 60_000),
    () => 100_000,
  );
  return { chat, ...opened("focused", chat, 70) };
}

describe("readOlderFocusedRows", () => {
  it("reads upward, one page at a time, until the list is whole", () => {
    const chat = weighing(
      chatOf(200, () => false),
      () => 100_000,
    );
    const { stream, read, loaded } = opened("focused", chat, 180);
    expect(stream.ranges).toEqual([]);

    expect(readToTheEnd(chat, stream, read)).toBe("done");

    expect(loaded()).toEqual(rowsFrom(0, 200));
    let above = 180;
    for (const ask of stream.ranges) {
      expect(ask.toOrdinal).toBe(above - 1);
      above = ask.fromOrdinal;
    }
    expect(above).toBe(0);
    expect(stream.ranges.length).toBeGreaterThan(1);
    const asked = stream.ranges.length;
    expect(read()).toBe("done");
    expect(stream.ranges).toHaveLength(asked);
  });

  it("asks for nothing when the list is held whole from the start", () => {
    const { stream, read } = opened(
      "focused",
      chatOf(30, () => false),
      0,
    );

    expect(read()).toBe("done");
    expect(stream.ranges).toEqual([]);
  });

  it("asks for nothing in a window that is not Focused", () => {
    const { stream, read } = opened(
      "detailed",
      chatOf(60, () => false),
      40,
    );

    expect(read()).toBe("done");
    expect(stream.ranges).toEqual([]);
  });

  it("waits for the index before it asks", () => {
    const harness = createHarness("focused", true);
    harnesses.push(harness);
    const stream = streamAt(harness.session, 0);
    answer(
      stream,
      inIndex(
        "focused",
        snapshotOf(
          chatOf(60, () => false),
          40,
        ),
      ),
    );
    const asked = stream.ranges.length;

    expect(
      harness.handle.store.getState().readOlderFocusedRows(LIMIT, false),
    ).toBe("waiting");
    expect(stream.ranges).toHaveLength(asked);
  });

  it("leaves the reads settled while a page is on its way", () => {
    const { stream, state, read } = longFocusedChat();
    expect(state().transcriptReadsSettled).toBe(true);

    expect(read()).toBe("asked");
    expect(state().transcriptReadsSettled).toBe(true);
    expect(read()).toBe("waiting");
    expect(stream.ranges).toHaveLength(1);

    // A hold makes the store plan its reads again, which is when it tells.
    const release = state().holdTranscriptOrdinal(75);
    expect(state().transcriptReadsSettled).toBe(true);
    release();
    expect(state().transcriptReadsSettled).toBe(true);
    expect(stream.ranges).toHaveLength(1);
  });

  it("does not hold up a jump, and asks for no page until it is answered", () => {
    const { chat, stream, state, read } = longFocusedChat();
    expect(read()).toBe("asked");
    const page = askAt(stream, 0);

    state().holdJumpTranscriptOrdinal(2);

    expect(stream.ranges).toHaveLength(2);
    const jump = askAt(stream, 1);
    expect(jump.fromOrdinal).toBeLessThanOrEqual(2);
    expect(jump.toOrdinal).toBeGreaterThanOrEqual(2);
    expect(jump.toOrdinal).toBeLessThan(page.fromOrdinal);
    answerAsk(stream, chat, page);
    expect(read()).toBe("waiting");
    expect(stream.ranges).toHaveLength(2);

    answerAsk(stream, chat, jump);
    expect(read()).toBe("asked");
    expect(stream.ranges).toHaveLength(3);
  });

  it.each([
    ["no page", false],
    ["a page", true],
  ])(
    "sends the reads of two places scrolled to at once with %s on its way",
    (_case, paging) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const { stream, state, read } = longFocusedChat();
      if (paging) expect(read()).toBe("asked");
      const before = stream.ranges.length;
      const asksFor = (ordinal: number) =>
        stream.ranges
          .slice(before)
          .some(
            (ask) => ask.fromOrdinal <= ordinal && ask.toOrdinal >= ordinal,
          );
      const scrollTo = (ordinal: number): void => {
        state().reportVisibleTranscriptRange({
          fromOrdinal: ordinal,
          toOrdinal: ordinal + 3,
        });
      };

      scrollTo(40);
      expect(asksFor(40)).toBe(true);
      scrollTo(5);
      expect(asksFor(5)).toBe(true);
    },
  );

  it("asks for only the rows a cut answer left out", () => {
    const { chat, stream, read, loaded } = longFocusedChat();
    expect(read()).toBe("asked");
    const page = askAt(stream, 0);
    expect(page.toOrdinal).toBeGreaterThan(page.fromOrdinal);

    // One byte of room: the host serves the first row and cuts the rest.
    stream.callbacks.onRange(
      hostAnswer(chat, { ...page, maxBytes: 1 }, page.epoch),
    );
    if (stream.ranges.length === 1) expect(read()).toBe("asked");

    expect(stream.ranges).toHaveLength(2);
    expect(askAt(stream, 1)).toMatchObject({
      fromOrdinal: page.fromOrdinal + 1,
      toOrdinal: page.toOrdinal,
    });
    answerLastAsk(stream, chat);
    expect(loaded()).toEqual(rowsFrom(page.fromOrdinal, 80));
  });

  it("asks once more for a page whose answer brings none of the rows", () => {
    const { chat, stream, state, read } = longFocusedChat();
    const answerEmpty = (): void => {
      const whole = hostAnswer(
        chat,
        askAt(stream, -1),
        askAt(stream, -1).epoch,
      );
      stream.callbacks.onRange({
        ...whole,
        range: { ...whole.range, rowIds: [], messages: [], events: [] },
      });
    };
    expect(read()).toBe("asked");
    const { fromOrdinal, toOrdinal } = askAt(stream, 0);
    const samePage = { fromOrdinal, toOrdinal };
    answerEmpty();

    expect(read()).toBe("asked");
    expect(stream.ranges).toHaveLength(2);
    expect(askAt(stream, 1)).toMatchObject(samePage);
    answerEmpty();
    expect(read()).toBe("done");
    expect(read()).toBe("done");
    expect(stream.ranges).toHaveLength(2);

    // Another caller has not seen the page come back empty.
    expect(state().readOlderFocusedRows(LIMIT, false)).toBe("asked");
    expect(stream.ranges).toHaveLength(3);
    expect(askAt(stream, 2)).toMatchObject(samePage);
  });

  it("goes on when rows are added while a page of one row is out", () => {
    const heavy = (rowCount: number) =>
      weighing(
        chatOf(rowCount, () => false),
        () => 900_000,
      );
    const { stream, state, read, loaded } = opened("focused", heavy(40), 38);
    // Two rows at a time: the screen reads the newer one, the older stays out.
    for (const [round, rowCount] of [42, 44].entries()) {
      const chat = heavy(rowCount);
      expect(read()).toBe("asked");
      const page = askAt(stream, -1);
      expect(page.toOrdinal).toBe(page.fromOrdinal);
      stream.callbacks.onIndexChanged(
        indexChanged({
          epoch: 1,
          rowCount,
          indexRevision: round + 1,
          changes: [
            { type: "appended", entries: chat.entries.slice(rowCount - 2) },
          ],
        }),
      );
      answerAsk(stream, chat, page);
      answerLastAsk(stream, chat);
      expect(state().transcriptWindow.rowCount).toBe(rowCount);
      expect(loaded()).toContain(page.fromOrdinal);
    }

    expect(read()).toBe("asked");
  });

  it("goes on past a row that loses its body below the last page", () => {
    const { chat, stream, read, loaded } = pagesApart();
    for (let page = 0; page < 3; page += 1) {
      expect(read()).toBe("asked");
      answerLastAsk(stream, chat);
    }
    const last = askAt(stream, -1);
    // A row of the first page: between the last page and the tail.
    const changed = askAt(stream, 0).toOrdinal - 4;
    expect(changed).toBeGreaterThan(last.toOrdinal);

    stream.callbacks.onIndexChanged(
      indexChanged({
        epoch: 1,
        rowCount: 80,
        indexRevision: 1,
        changes: [
          {
            type: "updated",
            entries: [
              {
                ordinal: changed,
                entry: { ...chat.entries[changed], bodyDigest: "edited" },
              },
            ],
          },
        ],
      }),
    );
    expect(loaded()).not.toContain(changed);
    expect(loaded()).toContain(last.fromOrdinal);

    expect(read()).toBe("asked");
    expect(askAt(stream, -1).toOrdinal).toBe(last.fromOrdinal - 1);
  });

  it("ends the read when the memory limit evicts rows while a page is out", () => {
    const { chat, stream, state, read, loaded } = pagesApart();
    for (let page = 0; page < 3; page += 1) {
      expect(read()).toBe("asked");
      answerLastAsk(stream, chat);
    }
    expect(read()).toBe("asked");
    const held = loaded().length;

    const memory = getProcessMemoryRuntime();
    const other = chatHolderId("host-other", "epic-other", "chat-other");
    onTestFinished(() => {
      memory.accountant.release(BUDGET_PLANE_IDS.chatWindows, other);
    });
    // Another chat takes the whole of what chats may hold.
    memory.accountant.settle(
      BUDGET_PLANE_IDS.chatWindows,
      other,
      CHAT_WINDOWS_SOFT_LIMIT_BYTES,
    );
    memory.accountant.reconcile(BUDGET_PLANE_IDS.chatWindows);
    expect(loaded().length).toBeLessThan(held);
    answerLastAsk(stream, chat);
    const asked = stream.ranges.length;

    expect(read()).toBe("done");
    expect(stream.ranges).toHaveLength(asked);
    expect(state().readOlderFocusedRows(LIMIT, false)).toBe("asked");
  });

  it("stops at the last row that fits under the limit, in pages under 1 MiB", () => {
    const chat = chatWithLongTexts(40, () => 300_000);
    const { stream, read, loaded } = opened("focused", chat, 38);

    expect(readToTheEnd(chat, stream, read)).toBe("done");

    // Thirteen rows of 300,000 bytes fit in 4 MiB, and a fourteenth does not.
    expect(loaded()).toEqual(rowsFrom(27, 40));
    for (const ask of stream.ranges) {
      expect((ask.toOrdinal - ask.fromOrdinal + 1) * 300_000).toBeLessThan(MIB);
    }
  });

  it("does not ask for a row bigger than the room left", () => {
    const chat = chatWithLongTexts(40, (ordinal) =>
      ordinal === 30 ? 5 * MIB : 1_000,
    );
    const { stream, read, loaded } = opened("focused", chat, 36);

    expect(readToTheEnd(chat, stream, read)).toBe("done");

    expect(loaded()).toEqual(rowsFrom(31, 40));
    expect(Math.min(...stream.ranges.map((ask) => ask.fromOrdinal))).toBe(31);
  });
});
