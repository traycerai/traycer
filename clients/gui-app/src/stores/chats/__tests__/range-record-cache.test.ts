import { describe, expect, it, vi } from "vitest";
import { assistantRow } from "@traycer/protocol/host/agent/gui/__tests__/chat-subscribe-frame-fixtures";
import {
  openAssistantMessageSchema,
  type OpenChatEvent,
  type OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  TRANSCRIPT_RANGE_HELD_RECORDS_MAX,
  type OpenChatRangeResponse,
  type TranscriptHeldRecord,
  type TranscriptOmittedRecord,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { CHAT_SUBSCRIBE_HELD_RECORDS_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-held-records";
import { MAX_OUTSTANDING_HYDRATION_REQUESTS } from "@/stores/chats/recovery-ledger";
import { recordByteLength } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import {
  RANGE_RECORD_CACHE_MAX_BYTES,
  RANGE_RECORD_FALLBACK_MAX,
  createRangeRecordCache,
  type RangeRestore,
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

const UNNAMED = { turns: null };

const heldTurn = { kind: "message", id: "t", tag: "v1" } as const;

function warmTurn() {
  const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MAX_BYTES);
  const message = turnMessage("t", "one");
  const selection = { turns: new Set(["t"]) };
  cache.remember(
    servedWhole({
      requestId: "first",
      messages: [message],
      events: [],
      tag: "v1",
    }),
    LINE,
    () => message,
  );
  return { cache, message, selection };
}

function omittedTurn(requestId: string): OpenChatRangeResponse {
  return withOmissions(requestId, [], [{ ...heldTurn, index: 0 }]);
}

/** Declared records in id order; the held list's own order carries nothing. */
function byId(
  held: readonly TranscriptHeldRecord[],
): readonly TranscriptHeldRecord[] {
  return [...held].sort((a, b) => a.id.localeCompare(b.id));
}

function restoredRange(result: RangeRestore): OpenChatRangeResponse {
  if (result.kind !== "restored")
    throw new Error(`Expected a restore, not ${result.kind}`);
  return result.range;
}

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
      byId(
        cache.declare("again", LINE, {
          turns: new Set(["t-1", "t-2"]),
        }),
      ),
    ).toEqual([
      { kind: "event", id: "e-1", tag: "v1" },
      { kind: "message", id: "t-1", tag: "v1" },
      { kind: "message", id: "t-2", tag: "v1" },
    ]);

    const between = turnMessage("t-3", "between");
    const restored = restoredRange(
      cache.restore(
        withOmissions(
          "again",
          [between],
          [
            { kind: "message", id: "t-1", tag: "v1", index: 0 },
            { kind: "message", id: "t-2", tag: "v1", index: 2 },
            { kind: "event", id: "e-1", tag: "v1", index: 0 },
          ],
        ),
      ),
    );

    expect(restored.messages).toEqual([head, between, tail]);
    expect(restored.messages[0]).toBe(head);
    expect(Object.isFrozen(head)).toBe(true);
    expect(restored.events[0]).toBe(event);
    expect(restored).not.toHaveProperty("omitted");
  });

  it.each([
    {
      label: "a tag other than the declared copy's",
      kind: "refused",
      omitted: [{ kind: "message", id: "t-1", tag: "v2", index: 0 }],
    },
    {
      label: "a record it never declared",
      kind: "malformed",
      omitted: [{ kind: "message", id: "t-9", tag: "v1", index: 0 }],
    },
    {
      label: "the same omission twice",
      kind: "malformed",
      omitted: [
        { kind: "message", id: "t-1", tag: "v1", index: 0 },
        { kind: "message", id: "t-1", tag: "v1", index: 1 },
      ],
    },
    {
      label: "positions out of order",
      kind: "malformed",
      omitted: [
        { kind: "message", id: "t-2", tag: "v1", index: 1 },
        { kind: "message", id: "t-1", tag: "v1", index: 0 },
      ],
    },
    {
      label: "a position past the complete array",
      kind: "malformed",
      omitted: [{ kind: "message", id: "t-1", tag: "v1", index: 2 }],
    },
  ] as const)("finds an answer naming $label $kind", ({ kind, omitted }) => {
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
    });
    const messages = [turnMessage("t-3", "between")];
    expect(cache.restore(withOmissions("again", messages, omitted))).toEqual(
      kind === "malformed"
        ? { kind }
        : { kind, range: withOmissions("again", messages, omitted) },
    );
  });

  it("finds an omission its read declared, and also tags whole at another version, malformed", () => {
    const { cache, selection } = warmTurn();
    cache.declare("again", LINE, selection);
    expect(
      cache.restore({
        ...omittedTurn("again"),
        recordTags: { messages: { t: "v2" }, events: {} },
      }),
    ).toEqual({ kind: "malformed" });
  });

  it("finds an omission malformed when its read declared nothing, until the ledger lets that read go", () => {
    const { cache, message, selection } = warmTurn();
    expect(cache.declare("cold", LINE, { turns: new Set() })).toEqual([]);
    expect(cache.restore(omittedTurn("cold"))).toEqual({ kind: "malformed" });
    expect(cache.restore(omittedTurn("cold"))).toEqual({ kind: "malformed" });
    cache.release("cold");
    expect(restoredRange(cache.restore(omittedTurn("cold"))).messages).toEqual([
      message,
    ]);
    expect(cache.declare("next", LINE, selection)).toEqual([heldTurn]);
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
    expect(cache.declare("a", LINE, { turns: new Set(["t-1"]) })).toEqual([]);

    cache.remember(answer, LINE, nothingHeld);
    expect(cache.declare("b", null, { turns: new Set(["t-1"]) })).toEqual([]);
    expect(
      cache.declare("c", LINE + 1, {
        turns: new Set(["t-1"]),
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
      byId(cache.declare("named", LINE, { turns: new Set(["t"]) })).map(
        ({ id }) => id,
      ),
    ).toEqual(["e", "s", "t"]);
  });

  it("indexes a changed steer under the assistant restored into the answer", () => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MAX_BYTES);
    const selection = { turns: new Set(["t"]) };
    const steer = steeredUser("s");
    cache.remember(
      servedWhole({
        requestId: "first",
        messages: [steeredTurn("t", "s"), steer],
        events: [],
        tag: "v1",
      }),
      LINE,
      nothingHeld,
    );
    cache.declare("stale", LINE, selection);
    cache.declare("update", LINE, selection);
    const incoming = withOmissions(
      "update",
      [{ ...steer, timestamp: 4 }],
      [{ ...heldTurn, index: 0 }],
    );
    cache.remember(restoredRange(cache.restore(incoming)), LINE, nothingHeld);
    const stale = restoredRange(
      cache.restore({
        ...incoming,
        requestId: "stale",
        messages: [steer],
        recordTags: { messages: { s: "v1" }, events: {} },
      }),
    );
    cache.remember(stale, LINE, nothingHeld);
    expect(byId(cache.declare("next", LINE, selection))).toEqual([
      { kind: "message", id: "s", tag: "fresh" },
      heldTurn,
    ]);
  });

  it("declares a turn's largest records when it holds more than a held list carries", () => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MAX_BYTES);
    const large = (eventId: string): OpenChatEvent => ({
      ...turnEvent(eventId, "t"),
      metadata: { output: "x".repeat(4096) },
    });
    const events = [
      large("large-first"),
      ...Array.from(
        { length: TRANSCRIPT_RANGE_HELD_RECORDS_MAX + 50 },
        (_, i) => turnEvent(`small-${i}`, "t"),
      ),
      large("large-last"),
    ];
    cache.remember(
      servedWhole({ requestId: "first", messages: [], events, tag: "v1" }),
      LINE,
      nothingHeld,
    );
    const held = cache.declare("again", LINE, { turns: new Set(["t"]) });
    expect(held).toHaveLength(TRANSCRIPT_RANGE_HELD_RECORDS_MAX);
    expect(held.slice(0, 2).map(({ id }) => id)).toEqual(
      expect.arrayContaining(["large-first", "large-last"]),
    );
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
      byId(
        cache.declare("named", LINE, {
          turns: new Set(["t", "x".repeat(257)]),
        }),
      ).map(({ id }) => id),
    ).toEqual([longest, "t"]);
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
      expect(cache.settle(window).rawBytes).toBe(
        owner === "window" ? 0 : recordByteLength(current),
      );
    },
  );

  it("charges a shared body when the window replaces it", () => {
    const { cache, message } = warmTurn();
    const replacement = { ...message, timestamp: 7 };
    expect(cache.settle(() => message).rawBytes).toBe(0);
    expect(cache.settle(() => replacement).rawBytes).toBe(
      recordByteLength(message),
    );
  });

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
    expect(cache.settle(window).rawBytes).toBe(0);
    expect(cache.declare("pin", LINE, UNNAMED)).toEqual([
      { kind: "message", id: "t", tag: "v1" },
    ]);
    expect(cache.settle(nothingHeld).rawBytes).toBe(0);
    expect(cache.restore(omittedTurn("pin")).kind).toBe("refused");
    expect(cache.declare("next", LINE, UNNAMED)).toEqual([]);
  });

  it("keeps all earlier pins when a ninth concurrent read goes out undeclared", () => {
    const { cache, message, selection } = warmTurn();
    cache.declare("miss", LINE, { turns: new Set(["other"]) });
    const declarations = Array.from(
      { length: MAX_OUTSTANDING_HYDRATION_REQUESTS },
      (_, index) => cache.declare(String(index), LINE, selection),
    );
    const overflow = cache.declare("overflow", LINE, selection);
    expect(overflow).toEqual([]);
    expect(declarations.at(-1)).toEqual([heldTurn]);
    // Only the oldest pin holds v1 now.
    cache.remember(
      servedWhole({
        requestId: "changed",
        messages: [turnMessage("t", "changed")],
        events: [],
        tag: "v2",
      }),
      LINE,
      nothingHeld,
    );
    for (let index = 1; index < MAX_OUTSTANDING_HYDRATION_REQUESTS; index += 1)
      cache.release(String(index));
    expect(restoredRange(cache.restore(omittedTurn("0"))).messages[0]).toBe(
      message,
    );
  });

  it("keeps a shared record after one of its declarations gets a malformed answer", () => {
    const { cache, message, selection } = warmTurn();
    cache.declare("bad", LINE, selection);
    cache.declare("good", LINE, selection);
    expect(
      cache.restore(
        withOmissions("bad", [message], [{ ...heldTurn, index: 0 }]),
      ),
    ).toEqual({ kind: "malformed" });
    expect(restoredRange(cache.restore(omittedTurn("good"))).messages[0]).toBe(
      message,
    );
    expect(cache.declare("next", LINE, selection)).toEqual([heldTurn]);
  });

  it("restores the exact declared tag if the window reacquires it after budget eviction", () => {
    const cache = createRangeRecordCache(1);
    const answer = servedWhole({
      requestId: "first",
      messages: [turnMessage("t", "one")],
      events: [],
      tag: "v1",
    });
    cache.remember(answer, LINE, () => answer.messages[0]);
    cache.declare("pin", LINE, UNNAMED);
    cache.settle(nothingHeld);
    expect(cache.declare("miss", LINE, UNNAMED)).toEqual([]);
    const reacquired = turnMessage("t", "one");
    cache.remember(
      { ...answer, requestId: "miss", messages: [reacquired] },
      LINE,
      () => reacquired,
    );
    expect(restoredRange(cache.restore(omittedTurn("pin"))).messages[0]).toBe(
      reacquired,
    );
  });

  it.each(["the original read", "another read"] as const)(
    "restores a late omission of a superseded version pinned by %s",
    (holder) => {
      const { cache, message, selection } = warmTurn();
      vi.useFakeTimers();
      try {
        cache.declare("late", LINE, selection);
        if (holder === "another read") {
          cache.declare("other", LINE, selection);
          cache.release("late");
        }
        cache.remember(
          servedWhole({
            requestId: "changed",
            messages: [turnMessage("t", "changed")],
            events: [],
            tag: "v2",
          }),
          LINE,
          nothingHeld,
        );
        vi.advanceTimersByTime(31_000);
        cache.settle(nothingHeld);
        expect(
          restoredRange(cache.restore(omittedTurn("late"))).messages[0],
        ).toBe(message);
        expect(cache.declare("next", LINE, selection)).toEqual([
          { kind: "message", id: "t", tag: "v2" },
        ]);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each(["message", "event"] as const)(
    "finds a duplicate %s id malformed",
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
      ).toEqual({ kind: "malformed" });
    },
  );

  it.each(["answer", "ledger eviction", "authority boundary"] as const)(
    "charges a superseded copy shared by two pins once and releases it on %s",
    (reason) => {
      const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MAX_BYTES);
      const old = turnMessage("t", "old");
      const current = turnMessage("t", "new");
      const window: WindowRecordLookup = () => current;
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
      cache.declare("pin", LINE, UNNAMED);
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
      expect(cache.settle(window).rawBytes).toBe(recordByteLength(old));
      cache.restore(withOmissions("one", [], []));
      expect(cache.settle(window).rawBytes).toBe(recordByteLength(old));
      if (reason === "authority boundary") cache.releaseAll();
      if (reason === "ledger eviction") cache.release("pin");
      if (reason === "answer") cache.restore(withOmissions("pin", [], []));
      expect(cache.settle(window).rawBytes).toBe(0);
      expect(cache.restore(omittedTurn("pin")).kind).toBe("refused");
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
    expect(cache.settle(nothingHeld)).toEqual({
      rawBytes: bytes,
      estimatedHeapBytes: bytes,
    });
  });
});
