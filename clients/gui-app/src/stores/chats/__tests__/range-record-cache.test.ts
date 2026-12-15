import { describe, expect, it } from "vitest";
import type {
  OpenChatEvent,
  OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type {
  OpenChatRangeResponse,
  TranscriptOmittedRecord,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { CHAT_SUBSCRIBE_HELD_RECORDS_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-held-records";
import { recordByteLength } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import {
  RANGE_RECORD_CACHE_MIN_BYTES,
  RANGE_RECORD_FALLBACK_MAX,
  createRangeRecordCache,
  type DeclarationReach,
  type RequiredRecords,
  type WindowRecordLookup,
} from "@/stores/chats/range-record-cache";

const LINE = CHAT_SUBSCRIBE_HELD_RECORDS_MINOR;

function turnMessage(turnId: string, text: string): OpenMessage {
  return {
    role: "assistant",
    messageId: turnId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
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
    startedAt: 1,
    timestamp: 2,
    turnId,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

/** A turn of `x` text over the test budget, steered to `steeredId` once. */
function steeredTurn(turnId: string, steeredId: string): OpenMessage {
  const turn = turnMessage(turnId, "x".repeat(4096));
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

const NOTHING_REQUIRED: RequiredRecords = {
  turns: new Set(),
  ordinals: new Set(),
};

function turns(keys: ReadonlySet<string>): DeclarationReach {
  return { kind: "turns", turns: keys };
}

function unnamed(fromOrdinal: number, toOrdinal: number): DeclarationReach {
  return { kind: "ordinals", range: { fromOrdinal, toOrdinal } };
}

describe("range record cache", () => {
  it("puts omissions back in the host's order, each message as a fresh copy of the declared one", () => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MIN_BYTES);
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
      null,
    );
    expect(
      cache.declare("again", LINE, turns(new Set(["t-1", "t-2"]))),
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
    expect(restored?.messages[0]).not.toBe(head);
    expect(restored?.events).toEqual([event]);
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
      label: "positions out of order",
      omitted: [
        { kind: "message", id: "t-2", tag: "v1", index: 1 },
        { kind: "message", id: "t-1", tag: "v1", index: 0 },
      ],
    },
    {
      label: "a position past the complete array",
      omitted: [{ kind: "message", id: "t-1", tag: "v1", index: 1 }],
    },
  ] as const)("refuses an answer naming $label", ({ omitted }) => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MIN_BYTES);
    cache.remember(
      servedWhole({
        requestId: "first",
        messages: [turnMessage("t-1", "one"), turnMessage("t-2", "two")],
        events: [],
        tag: "v1",
      }),
      LINE,
      null,
    );
    expect(cache.restore(withOmissions("again", [], omitted))).toBeNull();
  });

  it("restores a declared copy after a newer copy of the same record arrives", () => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MIN_BYTES);
    const declared = turnMessage("t-1", "declared");
    cache.remember(
      servedWhole({
        requestId: "first",
        messages: [declared],
        events: [],
        tag: "v1",
      }),
      LINE,
      null,
    );
    cache.declare("again", LINE, turns(new Set(["t-1"])));
    cache.remember(
      servedWhole({
        requestId: "other",
        messages: [turnMessage("t-1", "newer")],
        events: [],
        tag: "v2",
      }),
      LINE,
      null,
    );

    const restored = cache.restore(
      withOmissions(
        "again",
        [],
        [{ kind: "message", id: "t-1", tag: "v1", index: 0 }],
      ),
    );
    expect(restored?.messages).toEqual([declared]);
  });

  it("declares nothing below 1.59, and drops what it holds when the line changes", () => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MIN_BYTES);
    const answer = servedWhole({
      requestId: "first",
      messages: [turnMessage("t-1", "one")],
      events: [],
      tag: "v1",
    });
    cache.remember(answer, null, null);
    expect(cache.declare("a", LINE, turns(new Set(["t-1"])))).toEqual([]);

    cache.remember(answer, LINE, null);
    expect(cache.declare("b", null, turns(new Set(["t-1"])))).toEqual([]);
    expect(cache.declare("c", LINE + 1, turns(new Set(["t-1"])))).toEqual([]);

    cache.remember(
      servedWhole({
        requestId: "next",
        messages: [turnMessage("t-2", "two")],
        events: [],
        tag: "v1",
      }),
      LINE + 1,
      null,
    );
    expect(
      cache.declare("d", LINE + 1, turns(new Set(["t-1", "t-2"]))),
    ).toEqual([{ kind: "message", id: "t-2", tag: "v1" }]);
  });

  it("declares, for unnamed rows, what earlier answers brought to requests for the same ordinals", () => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MIN_BYTES);
    cache.remember(
      servedWhole({
        requestId: "saved-row",
        messages: [turnMessage("t-1", "saved row")],
        events: [turnEvent("e-1", "t-1")],
        tag: "v1",
      }),
      LINE,
      { fromOrdinal: 13, toOrdinal: 14 },
    );
    cache.remember(
      servedWhole({
        requestId: "elsewhere",
        messages: [turnMessage("t-2", "x".repeat(4096))],
        events: [],
        tag: "v1",
      }),
      LINE,
      { fromOrdinal: 30, toOrdinal: 31 },
    );
    expect(cache.declare("rebuild", LINE, unnamed(13, 14))).toEqual([
      { kind: "message", id: "t-1", tag: "v1" },
      { kind: "event", id: "e-1", tag: "v1" },
    ]);
  });

  it("caps the largest-first fallback when no earlier request asked for the ordinals", () => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MIN_BYTES);
    cache.remember(
      servedWhole({
        requestId: "many",
        messages: Array.from(
          { length: RANGE_RECORD_FALLBACK_MAX + 1 },
          (_, index) => turnMessage(`t-${index}`, "x".repeat(index)),
        ),
        events: [],
        tag: "v1",
      }),
      LINE,
      { fromOrdinal: 30, toOrdinal: 31 },
    );
    const declared = cache.declare("miss", LINE, unnamed(13, 14));
    expect(declared).toHaveLength(RANGE_RECORD_FALLBACK_MAX);
    expect(declared[0]).toMatchObject({
      id: `t-${RANGE_RECORD_FALLBACK_MAX}`,
    });
  });

  it("declares the largest records first when no earlier request asked for the ordinals", () => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MIN_BYTES);
    cache.remember(
      servedWhole({
        requestId: "first",
        messages: [
          turnMessage("small", "x"),
          turnMessage("large", "x".repeat(4096)),
          turnMessage("middle", "x".repeat(512)),
        ],
        events: [],
        tag: "v1",
      }),
      LINE,
      null,
    );
    expect(
      cache.declare("again", LINE, unnamed(0, 1)).map(({ id }) => id),
    ).toEqual(["large", "middle", "small"]);
  });

  it("charges only what the window does not hold, and keeps a pinned record over the cap", () => {
    const cache = createRangeRecordCache(RANGE_RECORD_CACHE_MIN_BYTES);
    const third = Math.ceil(RANGE_RECORD_CACHE_MIN_BYTES / 3);
    const oldest = turnMessage("oldest", "x".repeat(third));
    const middle = turnMessage("middle", "x".repeat(third));
    const newest = turnMessage("newest", "x".repeat(third));
    const huge = turnMessage("huge", "x".repeat(RANGE_RECORD_CACHE_MIN_BYTES));
    cache.remember(
      servedWhole({
        requestId: "first",
        messages: [oldest, middle, newest],
        events: [],
        tag: "v1",
      }),
      LINE,
      null,
    );
    expect(
      cache.declare("seat", LINE, turns(new Set(["oldest"]))),
    ).toHaveLength(1);
    const seated = cache.restore(
      withOmissions(
        "seat",
        [],
        [{ kind: "message", id: "oldest", tag: "v1", index: 0 }],
      ),
    )?.messages[0];
    cache.release("seat");
    // The window seats its own copy of `oldest`: it is not charged here.
    const window: WindowRecordLookup = (kind, id) =>
      kind === "message" && id === "oldest" ? seated : undefined;
    expect(cache.settle(window, NOTHING_REQUIRED).rawBytes).toBe(
      recordByteLength(middle) + recordByteLength(newest),
    );

    cache.remember(
      servedWhole({
        requestId: "second",
        messages: [huge],
        events: [],
        tag: "v1",
      }),
      LINE,
      null,
    );
    cache.declare("pinned", LINE, turns(new Set(["huge"])));
    // Over the cap the window's copy stays and the unpinned rest goes, oldest
    // first; the pinned record stays though it alone is over the minimum.
    expect(cache.settle(window, NOTHING_REQUIRED).rawBytes).toBe(
      recordByteLength(huge),
    );
    expect(
      cache.declare("after", LINE, unnamed(90, 91)).map(({ id }) => id),
    ).toEqual(["huge", "oldest"]);

    // Unpinned, nothing raises the cap above the minimum.
    cache.release("pinned");
    cache.release("after");
    expect(cache.settle(nothingHeld, NOTHING_REQUIRED).rawBytes).toBe(0);
  });

  it.each([
    {
      by: "its turn",
      required: { turns: new Set(["t-big"]), ordinals: new Set<number>() },
    },
    {
      by: "the ordinal it was asked at",
      required: { turns: new Set<string>(), ordinals: new Set([13]) },
    },
  ])(
    "keeps every record of a turn a required row lies in over the budget, found by $by",
    ({ required }) => {
      const cache = createRangeRecordCache(1024);
      cache.remember(
        servedWhole({
          requestId: "saved-row",
          messages: [steeredTurn("t-big", "s-1"), steeredUser("s-1")],
          events: [turnEvent("e-1", "t-big")],
          tag: "v1",
        }),
        LINE,
        { fromOrdinal: 13, toOrdinal: 14 },
      );

      expect(cache.settle(nothingHeld, required).rawBytes).toBeGreaterThan(
        1024,
      );
      expect(
        cache
          .declare("again", LINE, turns(new Set(["t-big"])))
          .map(({ id }) => id),
      ).toEqual(["s-1", "t-big", "e-1"]);
    },
  );
});
