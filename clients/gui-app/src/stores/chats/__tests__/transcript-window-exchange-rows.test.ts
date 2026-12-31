import { describe, expect, it } from "vitest";
import { botGreetingMessageId } from "@traycer/protocol/host/courier/constants";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import { TRANSCRIPT_RANGE_MAX_BYTES } from "@traycer/protocol/persistence/chat-transcript/read-range";
import {
  historyPageStart,
  isTailHydrated,
  planTranscriptHydration,
  transcriptHydrationGaps,
  transcriptTailEnd,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  skeletonEntry,
  span,
  windowOf,
  type SpanFixture,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";

/** A Focused row that only an exchange with a bot or thread of the task draws. */

const WORKER = "agent-worker";
const PEER = "agent-peer";

function drawn(rowId: string): RowSkeletonEntry {
  return { ...skeletonEntry(rowId), focusedClass: "drawn" };
}

function exchange(rowId: string, agentId: string): RowSkeletonEntry {
  return {
    ...skeletonEntry(rowId),
    focusedClass: "exchange",
    focusedExchangeAgentIds: [agentId],
  };
}

function record(messageId: string): Message {
  return messageSchema.parse({
    role: "user",
    messageId,
    sender: { type: "user", userId: "u-1" },
    message: { kind: "user", content: { type: "text", text: "hello" } },
    timestamp: 1000,
    sessionAnchor: null,
  });
}

function seated(fromOrdinal: number, rowId: string): SpanFixture {
  return { ...span(fromOrdinal, [rowId]), messages: [record(rowId)] };
}

function focusedWindow(
  skeleton: readonly RowSkeletonEntry[],
  spans: readonly SpanFixture[],
  peers: readonly string[],
): TranscriptWindow {
  return {
    ...windowOf({
      rowCount: skeleton.length,
      spans,
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    }),
    focused: { ruleVersion: 1 },
    exchangePeers: new Set(peers),
  };
}

function all(window: TranscriptWindow) {
  return { fromOrdinal: 0, toOrdinal: window.rowCount };
}

describe("Focused exchange rows with no peer among their agents", () => {
  const trailing = [
    drawn("m-0"),
    exchange("x-1", WORKER),
    exchange("x-2", PEER),
    exchange("x-3", WORKER),
  ];

  it("end the tail before them, and stop at a row with a peer", () => {
    const none = focusedWindow(trailing, [seated(0, "m-0")], []);
    const one = focusedWindow(trailing, [seated(0, "m-0")], [PEER]);

    expect(transcriptTailEnd(none)).toBe(1);
    expect(isTailHydrated(none)).toBe(true);
    expect(transcriptTailEnd(one)).toBe(3);
    expect(isTailHydrated(one)).toBe(false);
  });

  it("are no gap on their own and are trimmed from both ends of one", () => {
    const settled = focusedWindow(
      [
        drawn("m-0"),
        exchange("x-1", WORKER),
        exchange("x-2", WORKER),
        drawn("m-3"),
      ],
      [seated(0, "m-0"), seated(3, "m-3")],
      [],
    );
    const cold = focusedWindow(
      [
        exchange("x-0", WORKER),
        drawn("m-1"),
        exchange("x-2", WORKER),
        drawn("m-3"),
        exchange("x-4", WORKER),
      ],
      [],
      [],
    );

    expect(transcriptHydrationGaps(settled, all(settled))).toEqual([]);
    expect(transcriptHydrationGaps(cold, all(cold))).toEqual([
      { fromOrdinal: 1, toOrdinal: 4 },
    ]);
  });

  it("leave the first load asking from the first row that draws to the last", () => {
    // 13 rows that draw, at 20, 42, ... 284, among 300 that do not.
    const skeleton = Array.from({ length: 313 }, (_, at) =>
      at >= 20 && at <= 284 && (at - 20) % 22 === 0
        ? drawn(`m-${at}`)
        : exchange(`x-${at}`, WORKER),
    );
    const window = focusedWindow(skeleton, [], []);

    expect(planTranscriptHydration(window, null, [])).toEqual({
      fromOrdinal: 20,
      toOrdinal: 285,
    });
  });

  it("are still loaded when required", () => {
    const window = focusedWindow(
      [drawn("m-0"), exchange("x-1", WORKER), drawn("m-2")],
      [seated(0, "m-0"), seated(2, "m-2")],
      [],
    );

    expect(planTranscriptHydration(window, all(window), [])).toBeNull();
    expect(planTranscriptHydration(window, all(window), [1])).toEqual({
      fromOrdinal: 1,
      toOrdinal: 2,
    });
  });

  it("are still loaded when required though no row takes a place", () => {
    const window = focusedWindow(
      [exchange("x-0", WORKER), exchange("x-1", WORKER)],
      [],
      [],
    );

    expect(planTranscriptHydration(window, null, [1])).toEqual({
      fromOrdinal: 1,
      toOrdinal: 2,
    });
  });

  it("are not loaded with nothing required, on screen or not", () => {
    const window = focusedWindow(
      [exchange("x-0", WORKER), exchange("x-1", WORKER)],
      [],
      [],
    );

    expect(planTranscriptHydration(window, null, [])).toBeNull();
    expect(planTranscriptHydration(window, all(window), [])).toBeNull();
  });

  it("are still a gap when the row ends a new bot's greeting turn", () => {
    const greeting = botGreetingMessageId("chat-1");
    const window = focusedWindow(
      [
        { ...drawn(greeting), role: "user" },
        { ...exchange("x-1", WORKER), role: "user" },
        { ...exchange("x-2", WORKER), role: "user" },
        drawn("m-3"),
      ],
      [seated(0, greeting), seated(3, "m-3")],
      [],
    );

    expect(transcriptHydrationGaps(window, all(window))).toEqual([
      { fromOrdinal: 1, toOrdinal: 2 },
    ]);
  });

  it("count as any other row in the Detailed index", () => {
    const window: TranscriptWindow = {
      ...focusedWindow(trailing, [], []),
      focused: null,
    };

    expect(transcriptTailEnd(window)).toBe(4);
    expect(isTailHydrated(window)).toBe(false);
    expect(transcriptHydrationGaps(window, all(window))).toEqual([all(window)]);
    expect(planTranscriptHydration(window, null, [])).toEqual(all(window));
  });
});

describe("historyPageStart", () => {
  it("counts only rows that draw towards the page", () => {
    const window = focusedWindow(
      [
        drawn("m-0"),
        exchange("x-1", WORKER),
        drawn("m-2"),
        exchange("x-3", WORKER),
        exchange("x-4", WORKER),
        drawn("m-5"),
        exchange("x-6", WORKER),
      ],
      [],
      [],
    );

    expect(historyPageStart(window, 7, 2, TRANSCRIPT_RANGE_MAX_BYTES)).toBe(2);
  });

  it("ends the page at the byte limit of one range", () => {
    const large = (rowId: string): RowSkeletonEntry => ({
      ...drawn(rowId),
      byteLength: Math.floor(TRANSCRIPT_RANGE_MAX_BYTES * 0.4),
    });
    const window = focusedWindow(
      [large("m-0"), large("m-1"), large("m-2"), large("m-3")],
      [],
      [],
    );

    expect(historyPageStart(window, 4, 4, TRANSCRIPT_RANGE_MAX_BYTES)).toBe(2);
  });
});
