import { describe, expect, it } from "vitest";
import { assistantRow } from "@traycer/protocol/host/agent/gui/__tests__/chat-subscribe-frame-fixtures";
import {
  openAssistantMessageSchema,
  type OpenChatEvent,
  type OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type {
  OpenChatRangeResponse,
  TranscriptOmittedRecord,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { CHAT_SUBSCRIBE_HELD_RECORDS_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-held-records";
import { recordByteLength } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import {
  RANGE_RECORD_CACHE_MAX_BYTES,
  RANGE_RECORD_FALLBACK_MAX,
  createRangeRecordCache,
  type WindowRecordLookup,
} from "@/stores/chats/range-record-cache";

const LINE = CHAT_SUBSCRIBE_HELD_RECORDS_MINOR;

const assistant = openAssistantMessageSchema.parse(assistantRow([]));

function turnMessage(turnId: string, text: string): OpenMessage {
  return {
    ...assistant,
    messageId: turnId,
    turnId,
    blocks: [
      {
        type: "text",
        blockId: `${turnId}-text`,
        status: "completed",
        timestamp: 2,
        text,
        providerNotice: null,
      },
    ],
  };
}

function steeredTurn(turnId: string, steeredId: string): OpenMessage {
  const turn = turnMessage(turnId, "text");
  if (turn.role !== "assistant") throw new Error("Expected an assistant turn");
  return {
    ...turn,
    blocks: [
      ...turn.blocks,
      {
        type: "steer",
        blockId: `steer-${steeredId}`,
        status: "completed",
        timestamp: 3,
        queueItemId: `queue-${steeredId}`,
        messageId: steeredId,
        content: { type: "doc" },
        mode: "safe_point",
        sender: null,
      },
    ],
  };
}

function steeredUser(messageId: string): OpenMessage {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: "user-1" },
    message: {
      kind: "agent",
      content: { type: "text", text: "steer" },
      fromAgentId: "agent-1",
      senderTitle: null,
      senderHarnessId: null,
      reply: { expectsReply: false },
    },
    timestamp: 3,
    sessionAnchor: null,
  };
}

function turnEvent(eventId: string, turnId: string): OpenChatEvent {
  return {
    eventId,
    type: "queue.cancelled",
    timestamp: 3,
    clientActionId: null,
    actor: null,
    message: null,
    turnId,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: {},
  };
}

/** A 1.59 answer serving `messages` and `events` whole, each at its tag. */
function servedWhole(input: {
  readonly requestId: string;
  readonly messages: readonly OpenMessage[];
  readonly events: readonly OpenChatEvent[];
  readonly tag: string;
}): OpenChatRangeResponse {
  return {
    requestId: input.requestId,
    epoch: 1,
    fromOrdinal: 0,
    rowIds: input.messages.map(({ messageId }) => `row-${messageId}`),
    messages: [...input.messages],
    events: [...input.events],
    rowContext: {},
    reachedStart: false,
    reachedEnd: false,
    recordTags: {
      messages: Object.fromEntries(
        input.messages.map(({ messageId }) => [messageId, input.tag]),
      ),
      events: Object.fromEntries(
        input.events.map(({ eventId }) => [eventId, input.tag]),
      ),
    },
  };
}

/** A 1.59 answer to `requestId` serving `messages` whole and naming `omitted`. */
function withOmissions(
  requestId: string,
  messages: readonly OpenMessage[],
  omitted: readonly TranscriptOmittedRecord[],
): OpenChatRangeResponse {
  return {
    ...servedWhole({ requestId, messages, events: [], tag: "fresh" }),
    omitted: [...omitted],
  };
}

const nothingHeld: WindowRecordLookup = () => undefined;

const DEADLINE = Number.POSITIVE_INFINITY;
const UNNAMED = { turns: null, deadline: DEADLINE };

describe("range record cache", () => {
  it("puts omissions back in the host's order, sharing the declared objects", () => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MAX_BYTES);
    const head = turnMessage("t-1", "head");
    const tail = turnMessage("t-2", "tail");
    const event = turnEvent("e-1", "t-1");
    cache.remember(
      servedWhole({
        requestId: "first",
        messages: [head, tail],
        events: [event],
        tag: "v1",
      }),
      LINE,
      nothingHeld,
    );
    expect(
      cache.declare("again", LINE, {
        turns: new Set(["t-1", "t-2"]),
        deadline: DEADLINE,
      }),
    ).toEqual([
      { kind: "message", id: "t-2", tag: "v1" },
      { kind: "message", id: "t-1", tag: "v1" },
      { kind: "event", id: "e-1", tag: "v1" },
    ]);

    const between = turnMessage("t-3", "between");
    const restored = cache.restore(
      withOmissions(
        "again",
        [between],
        [
          { kind: "message", id: "t-1", tag: "v1", index: 0 },
          { kind: "message", id: "t-2", tag: "v1", index: 2 },
          { kind: "event", id: "e-1", tag: "v1", index: 0 },
        ],
      ),
    );

    expect(restored?.messages).toEqual([head, between, tail]);
    expect(restored?.messages[0]).toBe(head);
    expect(Object.isFrozen(head)).toBe(true);
    expect(restored?.events[0]).toBe(event);
    expect(restored).not.toHaveProperty("omitted");
  });

  it.each([
    {
      label: "a tag other than the declared copy's",
      omitted: [{ kind: "message", id: "t-1", tag: "v2", index: 0 }],
    },
    {
      label: "a record it never held",
      omitted: [{ kind: "message", id: "t-9", tag: "v1", index: 0 }],
    },
    {
      label: "the same omission twice",
      omitted: [
        { kind: "message", id: "t-1", tag: "v1", index: 0 },
        { kind: "message", id: "t-1", tag: "v1", index: 1 },
      ],
    },
    {
      label: "positions out of order",
      omitted: [
        { kind: "message", id: "t-2", tag: "v1", index: 1 },
        { kind: "message", id: "t-1", tag: "v1", index: 0 },
      ],
    },
    {
      label: "a position past the complete array",
      omitted: [{ kind: "message", id: "t-1", tag: "v1", index: 2 }],
    },
  ] as const)("refuses an answer naming $label", ({ omitted }) => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MAX_BYTES);
    cache.remember(
      servedWhole({
        requestId: "first",
        messages: [turnMessage("t-1", "one"), turnMessage("t-2", "two")],
        events: [],
        tag: "v1",
      }),
      LINE,
      nothingHeld,
    );
    cache.declare("again", LINE, {
      turns: new Set(["t-1", "t-2"]),
      deadline: DEADLINE,
    });
    const messages = [turnMessage("t-3", "between")];
    expect(cache.restore(withOmissions("again", messages, omitted))).toBeNull();
  });

  it("restores a declared copy after a newer copy of the same record arrives", () => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MAX_BYTES);
    const declared = turnMessage("t-1", "declared");
    cache.remember(
      servedWhole({
        requestId: "first",
        messages: [declared],
        events: [],
        tag: "v1",
      }),
      LINE,
      nothingHeld,
    );
    cache.declare("again", LINE, {
      turns: new Set(["t-1"]),
      deadline: DEADLINE,
    });
    cache.remember(
      servedWhole({
        requestId: "other",
        messages: [turnMessage("t-1", "newer")],
        events: [],
        tag: "v2",
      }),
      LINE,
      nothingHeld,
    );

    const restored = cache.restore(
      withOmissions(
        "again",
        [],
        [{ kind: "message", id: "t-1", tag: "v1", index: 0 }],
      ),
    );
    expect(restored?.messages).toEqual([declared]);
    expect(cache.declare("next", LINE, UNNAMED)).toEqual([
      { kind: "message", id: "t-1", tag: "v2" },
    ]);
  });

  it("declares nothing below 1.59, and drops what it holds when the line changes", () => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MAX_BYTES);
    const answer = servedWhole({
      requestId: "first",
      messages: [turnMessage("t-1", "one")],
      events: [],
      tag: "v1",
    });
    cache.remember(answer, null, nothingHeld);
    expect(
      cache.declare("a", LINE, { turns: new Set(["t-1"]), deadline: DEADLINE }),
    ).toEqual([]);

    cache.remember(answer, LINE, nothingHeld);
    expect(
      cache.declare("b", null, { turns: new Set(["t-1"]), deadline: DEADLINE }),
    ).toEqual([]);
    expect(
      cache.declare("c", LINE + 1, {
        turns: new Set(["t-1"]),
        deadline: DEADLINE,
      }),
    ).toEqual([]);

    cache.remember(
      servedWhole({
        requestId: "next",
        messages: [turnMessage("t-2", "two")],
        events: [],
        tag: "v1",
      }),
      LINE + 1,
      nothingHeld,
    );
    expect(
      cache.declare("d", LINE + 1, {
        turns: new Set(["t-1", "t-2"]),
        deadline: DEADLINE,
      }),
    ).toEqual([{ kind: "message", id: "t-2", tag: "v1" }]);
  });

  it("keeps steered users and events with their turn and excludes other turns", () => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MAX_BYTES);
    cache.remember(
      servedWhole({
        requestId: "first",
        messages: [
          steeredTurn("t", "s"),
          steeredUser("s"),
          turnMessage("other", "text"),
        ],
        events: [turnEvent("e", "t")],
        tag: "v1",
      }),
      LINE,
      nothingHeld,
    );
    expect(
      cache
        .declare("named", LINE, { turns: new Set(["t"]), deadline: DEADLINE })
        .map(({ id }) => id),
    ).toEqual(["s", "t", "e"]);
  });

  it("takes the largest 256 declarable records for unnamed rows", () => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MAX_BYTES);
    const messages = Array.from(
      { length: RANGE_RECORD_FALLBACK_MAX + 1 },
      (_, i) => turnMessage(String(i).padStart(3, "0"), "x".repeat(i)),
    );
    cache.remember(
      servedWhole({
        requestId: "first",
        messages: [...messages, turnMessage("x".repeat(257), "x".repeat(4096))],
        events: [turnEvent("", "t")],
        tag: "v1",
      }),
      LINE,
      nothingHeld,
    );
    expect(
      cache.declare("fallback", LINE, UNNAMED).map(({ id }) => id),
    ).toEqual(
      messages
        .slice(1)
        .reverse()
        .map((message) => message.messageId),
    );
  });

  it("accepts boundary ids and excludes invalid ids from named turns", () => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MAX_BYTES);
    const longest = "e".repeat(256);
    cache.remember(
      servedWhole({
        requestId: "first",
        messages: [turnMessage("t", "yes"), turnMessage("x".repeat(257), "no")],
        events: [turnEvent("", "t"), turnEvent(longest, "t")],
        tag: "v1",
      }),
      LINE,
      nothingHeld,
    );
    expect(
      cache
        .declare("named", LINE, {
          turns: new Set(["t", "x".repeat(257)]),
          deadline: DEADLINE,
        })
        .map(({ id }) => id),
    ).toEqual(["t", longest]);
  });

  it.each(["window", "cache"] as const)(
    "leaves v2 in the %s when a late whole v1 is discarded",
    (owner) => {
      const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MAX_BYTES);
      const current = turnMessage("t", "new");
      const window: WindowRecordLookup = () =>
        owner === "window" ? current : undefined;
      cache.declare("late", LINE, UNNAMED);
      cache.declare("newer", LINE, UNNAMED);
      const newer = servedWhole({
        requestId: "newer",
        messages: [current],
        events: [],
        tag: "v2",
      });
      cache.restore(newer);
      cache.remember(newer, LINE, window);
      const late = servedWhole({
        requestId: "late",
        messages: [turnMessage("t", "old")],
        events: [],
        tag: "v1",
      });
      cache.restore(late);
      cache.remember(late, LINE, window);
      expect(cache.declare("next", LINE, UNNAMED)).toEqual([
        { kind: "message", id: "t", tag: "v2" },
      ]);
      expect(cache.settle(window, performance.now()).rawBytes).toBe(
        owner === "window" ? 0 : recordByteLength(current),
      );
    },
  );

  it("never exceeds the budget when a pinned body leaves the window", () => {
    const cache = createRangeRecordCache(1);
    const message = turnMessage("t", "big");
    const window: WindowRecordLookup = () => message;
    cache.remember(
      servedWhole({
        requestId: "first",
        messages: [{ ...message }],
        events: [],
        tag: "v1",
      }),
      LINE,
      window,
    );
    expect(cache.settle(window, performance.now()).rawBytes).toBe(0);
    expect(cache.declare("pin", LINE, UNNAMED)).toEqual([
      { kind: "message", id: "t", tag: "v1" },
    ]);
    expect(cache.settle(nothingHeld, performance.now()).rawBytes).toBe(0);
    expect(
      cache.restore(
        withOmissions(
          "pin",
          [],
          [{ kind: "message", id: "t", tag: "v1", index: 0 }],
        ),
      ),
    ).toBeNull();
    expect(cache.declare("next", LINE, UNNAMED)).toEqual([]);
  });

  it("drops an expired declaration on a late omission before the retry", () => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MAX_BYTES);
    const deadline = performance.now() + 30_000;
    cache.remember(
      servedWhole({
        requestId: "first",
        messages: [turnMessage("t", "one")],
        events: [],
        tag: "v1",
      }),
      LINE,
      nothingHeld,
    );
    cache.declare("pin", LINE, { turns: null, deadline });
    cache.settle(nothingHeld, deadline);
    expect(
      cache.restore(
        withOmissions(
          "pin",
          [],
          [{ kind: "message", id: "t", tag: "v1", index: 0 }],
        ),
      ),
    ).toBeNull();
    expect(cache.declare("retry", LINE, UNNAMED)).toEqual([]);
  });

  it("refuses an undeclared omission even when another request pinned the copy", () => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MAX_BYTES);
    cache.remember(
      servedWhole({
        requestId: "first",
        messages: [turnMessage("t", "one"), turnMessage("other", "two")],
        events: [],
        tag: "v1",
      }),
      LINE,
      nothingHeld,
    );
    cache.declare("one", LINE, { turns: new Set(["t"]), deadline: DEADLINE });
    cache.declare("two", LINE, {
      turns: new Set(["other"]),
      deadline: DEADLINE,
    });
    expect(
      cache.restore(
        withOmissions(
          "one",
          [],
          [{ kind: "message", id: "other", tag: "v1", index: 0 }],
        ),
      ),
    ).toBeNull();
    expect(
      cache.declare("retry", LINE, {
        turns: new Set(["t"]),
        deadline: DEADLINE,
      }),
    ).toEqual([]);
  });

  it.each(["message", "event"] as const)(
    "refuses a duplicate %s id and forgets the bad declaration",
    (kind) => {
      const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MAX_BYTES);
      const answer = servedWhole({
        requestId: "first",
        messages: [turnMessage("t", "one")],
        events: [turnEvent("e", "t")],
        tag: "v1",
      });
      cache.remember(answer, LINE, nothingHeld);
      cache.declare("again", LINE, UNNAMED);
      expect(
        cache.restore({
          ...answer,
          requestId: "again",
          omitted: [
            { kind, id: kind === "message" ? "t" : "e", tag: "v1", index: 0 },
          ],
        }),
      ).toBeNull();
      expect(cache.declare("retry", LINE, UNNAMED)).toEqual([]);
    },
  );

  it.each(["answer", "deadline", "disconnect"] as const)(
    "charges a superseded copy shared by two pins once and releases it on %s",
    (reason) => {
      const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MAX_BYTES);
      const old = turnMessage("t", "old");
      const current = turnMessage("t", "new");
      const window: WindowRecordLookup = () => current;
      const deadline = performance.now() + 30_000;
      cache.remember(
        servedWhole({
          requestId: "first",
          messages: [old],
          events: [],
          tag: "v1",
        }),
        LINE,
        nothingHeld,
      );
      cache.declare("one", LINE, UNNAMED);
      cache.declare("pin", LINE, { turns: null, deadline });
      cache.remember(
        servedWhole({
          requestId: "newer",
          messages: [current],
          events: [],
          tag: "v2",
        }),
        LINE,
        window,
      );
      expect(cache.settle(window, performance.now()).rawBytes).toBe(
        recordByteLength(old),
      );
      cache.restore(withOmissions("one", [], []));
      expect(cache.settle(window, performance.now()).rawBytes).toBe(
        recordByteLength(old),
      );
      if (reason === "disconnect") cache.releaseAll();
      if (reason === "answer") cache.restore(withOmissions("pin", [], []));
      expect(
        cache.settle(
          window,
          reason === "deadline" ? deadline : performance.now(),
        ).rawBytes,
      ).toBe(0);
      expect(
        cache.restore(
          withOmissions(
            "pin",
            [],
            [{ kind: "message", id: "t", tag: "v1", index: 0 }],
          ),
        ),
      ).toBeNull();
      expect(cache.declare("next", LINE, UNNAMED)).toEqual([
        { kind: "message", id: "t", tag: "v2" },
      ]);
    },
  );

  it("bounds whole answers before the next declaration and charges only the newest fitting bodies", () => {
    const earlier = turnMessage("a", "one");
    const recent = turnMessage("b", "two");
    const bytes = recordByteLength(recent);
    const cache = createRangeRecordCache(bytes);
    cache.remember(
      servedWhole({
        requestId: "first",
        messages: [earlier, recent],
        events: [],
        tag: "v1",
      }),
      LINE,
      nothingHeld,
    );
    expect(cache.declare("again", LINE, UNNAMED)).toEqual([
      { kind: "message", id: "b", tag: "v1" },
    ]);
    expect(cache.settle(nothingHeld, performance.now())).toEqual({
      rawBytes: bytes,
      estimatedHeapBytes: bytes,
    });
  });
});
