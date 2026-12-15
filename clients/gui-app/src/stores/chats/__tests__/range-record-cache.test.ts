import { describe, expect, it } from "vitest";
import type {
  OpenChatEvent,
  OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  TRANSCRIPT_RANGE_HELD_RECORDS_MAX,
  type OpenChatRangeResponse,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { recordByteLength } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import { CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES } from "@/stores/replica-memory/chat-window-budget";
import { validateRangeAnswer } from "@/stores/chats/range-answer-validation";
import {
  RANGE_RECORD_CACHE_MAX_BYTES,
  RANGE_RECORD_FALLBACK_MAX,
  createRangeRecordCache,
  type RangeDeclaration,
} from "@/stores/chats/range-record-cache";
import { countingLedger } from "./counting-ledger";
import {
  LINE,
  NOTHING_HELD,
  heldCopy,
  servedWhole,
  turnEvent,
  turnMessage,
  windowHolding,
} from "./range-record-fixtures";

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

/** A cache whose live declarations are whatever the test puts in `live`. */
function cacheWith(maxBytes: number) {
  const live: RangeDeclaration[] = [];
  return { cache: createRangeRecordCache(maxBytes, () => [...live]), live };
}

function declaredIds(declaration: RangeDeclaration | null): readonly string[] {
  return [...(declaration?.copies.values() ?? [])].map(({ id }) => id).sort();
}

function whole(
  messages: readonly OpenMessage[],
  events: readonly OpenChatEvent[],
  tag: string,
): OpenChatRangeResponse {
  return servedWhole({ requestId: "read", messages, events, tag });
}

/** What the cache must charge for `bodies` held outside the window. */
function chargeOf(bodies: readonly (OpenMessage | OpenChatEvent)[]) {
  const rawBytes = bodies.reduce(
    (sum, body) => sum + recordByteLength(body),
    0,
  );
  return {
    rawBytes,
    estimatedHeapBytes:
      rawBytes + bodies.length * CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES,
  };
}

describe("range record cache", () => {
  it("declares a turn's records, its steered users and events with it, and no other turn's", () => {
    const { cache } = cacheWith(RANGE_RECORD_CACHE_MAX_BYTES);
    cache.remember(
      whole(
        [steeredTurn("t", "s"), steeredUser("s"), turnMessage("other", "x")],
        [turnEvent("e", "t")],
        "v1",
      ),
      LINE,
      NOTHING_HELD,
    );
    expect(declaredIds(cache.declare(LINE, new Set(["t"])))).toEqual([
      "e",
      "s",
      "t",
    ]);
    expect(cache.declare(LINE, new Set(["none"]))).toBeNull();
  });

  it("declares nothing below 1.59, or on a line it holds nothing for", () => {
    const { cache } = cacheWith(RANGE_RECORD_CACHE_MAX_BYTES);
    const turns = new Set(["t-1", "t-2"]);
    cache.remember(
      whole([turnMessage("t-1", "one")], [], "v1"),
      null,
      NOTHING_HELD,
    );
    expect(cache.declare(LINE, turns)).toBeNull();

    cache.remember(
      whole([turnMessage("t-1", "one")], [], "v1"),
      LINE,
      NOTHING_HELD,
    );
    expect(cache.declare(null, turns)).toBeNull();
    expect(cache.declare(LINE + 1, turns)).toBeNull();

    cache.remember(
      whole([turnMessage("t-2", "two")], [], "v1"),
      LINE + 1,
      NOTHING_HELD,
    );
    expect(declaredIds(cache.declare(LINE + 1, turns))).toEqual(["t-2"]);
  });

  it("declares a turn's largest records when it holds more than a held list carries", () => {
    const { cache } = cacheWith(RANGE_RECORD_CACHE_MAX_BYTES);
    const large = (eventId: string): OpenChatEvent => ({
      ...turnEvent(eventId, "t"),
      metadata: { output: "x".repeat(4096) },
    });
    cache.remember(
      whole(
        [],
        [
          large("large-first"),
          ...Array.from(
            { length: TRANSCRIPT_RANGE_HELD_RECORDS_MAX + 50 },
            (_, i) => turnEvent(`small-${i}`, "t"),
          ),
          large("large-last"),
        ],
        "v1",
      ),
      LINE,
      NOTHING_HELD,
    );
    const ids = declaredIds(cache.declare(LINE, new Set(["t"])));
    expect(ids).toHaveLength(TRANSCRIPT_RANGE_HELD_RECORDS_MAX);
    expect(ids).toEqual(expect.arrayContaining(["large-first", "large-last"]));
  });

  it("declares the largest 256 records it holds for rows the index does not name", () => {
    const { cache } = cacheWith(RANGE_RECORD_CACHE_MAX_BYTES);
    const messages = Array.from(
      { length: RANGE_RECORD_FALLBACK_MAX + 1 },
      (_, i) => turnMessage(String(i).padStart(3, "0"), "x".repeat(i)),
    );
    cache.remember(whole(messages, [], "v1"), LINE, NOTHING_HELD);
    expect(declaredIds(cache.declare(LINE, null))).toEqual(
      messages.slice(1).map(({ messageId }) => messageId),
    );
  });

  it("ranks a body the window holds by the window's charge, without measuring it", () => {
    const { cache } = cacheWith(RANGE_RECORD_CACHE_MAX_BYTES);
    const shared = turnEvent("shared", "t");
    const window = {
      ...NOTHING_HELD,
      events: new Map([
        [
          "shared",
          {
            record: shared,
            bytes: Number.MAX_SAFE_INTEGER,
            servedAt: 0,
            touchedAt: 0,
          },
        ],
      ]),
    };
    cache.remember(
      whole(
        [],
        [
          ...Array.from(
            { length: TRANSCRIPT_RANGE_HELD_RECORDS_MAX },
            (_, i) => ({
              ...turnEvent(`other-${i}`, "t"),
              metadata: { output: "x".repeat(64) },
            }),
          ),
          shared,
        ],
        "v1",
      ),
      LINE,
      window,
    );
    expect(declaredIds(cache.declare(LINE, new Set(["t"])))).toContain(
      "shared",
    );
  });

  it("keeps only ids a declaration may carry", () => {
    const { cache } = cacheWith(RANGE_RECORD_CACHE_MAX_BYTES);
    const longest = "e".repeat(256);
    cache.remember(
      whole(
        [turnMessage("t", "yes"), turnMessage("x".repeat(257), "no")],
        [turnEvent("", "t"), turnEvent(longest, "t")],
        "v1",
      ),
      LINE,
      NOTHING_HELD,
    );
    expect(
      declaredIds(cache.declare(LINE, new Set(["t", "x".repeat(257)]))),
    ).toEqual([longest, "t"]);
  });

  it("keeps the window's body when a discarded answer serves another", () => {
    const { cache } = cacheWith(RANGE_RECORD_CACHE_MAX_BYTES);
    const current = turnMessage("t", "new");
    const window = windowHolding([current]);
    cache.remember(whole([current], [], "v2"), LINE, window);
    cache.remember(whole([turnMessage("t", "old")], [], "v1"), LINE, window);
    expect([
      ...(cache.declare(LINE, new Set(["t"]))?.copies.values() ?? []),
    ]).toEqual([expect.objectContaining({ tag: "v2", record: current })]);
  });

  it("charges each body it holds that the window does not, once, with the window's per-record overhead", () => {
    const { cache, live } = cacheWith(RANGE_RECORD_CACHE_MAX_BYTES);
    const shared = turnMessage("a", "in the window");
    const alone = turnMessage("b", "only here");
    const event = turnEvent("e", "a");
    const superseded = turnMessage("c", "first version");
    cache.remember(
      whole([shared, alone, superseded], [event], "v1"),
      LINE,
      NOTHING_HELD,
    );
    const declared = cache.declare(LINE, new Set(["a", "b", "c"]));
    if (declared === null) throw new Error("Expected a declaration");
    live.push(declared, declared);
    cache.remember(
      whole([turnMessage("c", "second version")], [], "v2"),
      LINE,
      NOTHING_HELD,
    );
    const window = windowHolding([shared]);
    expect(cache.settle(window)).toEqual(
      chargeOf([alone, event, superseded, turnMessage("c", "second version")]),
    );
    live.length = 0;
    expect(cache.settle(window)).toEqual(
      chargeOf([alone, event, turnMessage("c", "second version")]),
    );
  });

  it("keeps every declared copy past the budget and drops the oldest entries instead", () => {
    const pinned = turnMessage("pinned", "declared");
    const older = turnMessage("older", "x".repeat(64));
    const newer = turnMessage("newer", "x".repeat(64));
    const { cache, live } = cacheWith(
      recordByteLength(pinned) + recordByteLength(newer),
    );
    cache.remember(whole([pinned], [], "v1"), LINE, windowHolding([pinned]));
    const declared = cache.declare(LINE, new Set(["pinned"]));
    if (declared === null) throw new Error("Expected a declaration");
    live.push(declared);
    cache.remember(whole([older, newer], [], "v1"), LINE, NOTHING_HELD);

    expect(cache.settle(NOTHING_HELD)).toEqual(chargeOf([pinned, newer]));
    expect(
      declaredIds(cache.declare(LINE, new Set(["pinned", "older", "newer"]))),
    ).toEqual(["newer", "pinned"]);
    expect(declared.copies.get("message:pinned")?.record).toBe(pinned);
  });

  it("holds a declared copy larger than the whole budget until its declaration ends, then drops it", () => {
    const pinned = turnMessage("pinned", "x".repeat(256));
    const { cache, live } = cacheWith(recordByteLength(pinned) - 1);
    cache.remember(whole([pinned], [], "v1"), LINE, windowHolding([pinned]));
    const declared = cache.declare(LINE, new Set(["pinned"]));
    if (declared === null) throw new Error("Expected a declaration");
    live.push(declared);

    expect(cache.settle(NOTHING_HELD)).toEqual(chargeOf([pinned]));
    live.length = 0;
    expect(cache.settle(NOTHING_HELD)).toEqual(chargeOf([]));
    expect(cache.declare(LINE, new Set(["pinned"]))).toBeNull();
  });

  it("keeps a restored record as the newest, so the budget drops older entries first", () => {
    const first = turnMessage("t-1", "x".repeat(64));
    const second = turnMessage("t-2", "x".repeat(64));
    const third = turnMessage("t-3", "x".repeat(64));
    const { cache } = cacheWith(
      recordByteLength(first) + recordByteLength(third),
    );
    cache.remember(whole([first, second], [], "v1"), LINE, NOTHING_HELD);
    const declared = cache.declare(LINE, new Set(["t-1"]));
    if (declared === null) throw new Error("Expected a declaration");
    const complete = validateRangeAnswer(
      {
        ...whole([], [], "v1"),
        omitted: [{ kind: "message", id: "t-1", tag: "v1", index: 0 }],
      },
      declared,
      LINE,
    );
    if (complete === null) throw new Error("Expected a complete answer");
    cache.remember(complete, LINE, NOTHING_HELD);
    cache.remember(whole([third], [], "v1"), LINE, NOTHING_HELD);
    expect(
      declaredIds(cache.declare(LINE, new Set(["t-1", "t-2", "t-3"]))),
    ).toEqual(["t-1", "t-3"]);
  });

  it("restores a late omission of a superseded version from its request's own declaration", () => {
    const { cache, live } = cacheWith(RANGE_RECORD_CACHE_MAX_BYTES);
    const original = turnMessage("t", "one");
    cache.remember(whole([original], [], "v1"), LINE, NOTHING_HELD);
    const late = cache.declare(LINE, new Set(["t"]));
    if (late === null) throw new Error("Expected a declaration");
    live.push(late);
    cache.remember(
      whole([turnMessage("t", "changed")], [], "v2"),
      LINE,
      NOTHING_HELD,
    );
    cache.settle(NOTHING_HELD);

    const complete = validateRangeAnswer(
      {
        ...whole([], [], "v1"),
        omitted: [{ kind: "message", id: "t", tag: "v1", index: 0 }],
      },
      late,
      LINE,
    );
    expect(complete?.messages[0]).toBe(original);
    expect([
      ...(cache.declare(LINE, new Set(["t"]))?.copies.values() ?? []),
    ]).toEqual([expect.objectContaining({ tag: "v2" })]);
  });

  it("indexes a steer served whole next to a restored turn under that turn", () => {
    const { cache } = cacheWith(RANGE_RECORD_CACHE_MAX_BYTES);
    const turn = steeredTurn("t", "s");
    cache.remember(
      whole([turn, steeredUser("s")], [], "v1"),
      LINE,
      NOTHING_HELD,
    );
    const declared = cache.declare(LINE, new Set(["t"]));
    if (declared === null) throw new Error("Expected a declaration");
    const complete = validateRangeAnswer(
      {
        ...whole([{ ...steeredUser("s"), timestamp: 4 }], [], "fresh"),
        omitted: [{ kind: "message", id: "t", tag: "v1", index: 0 }],
      },
      { ...declared, copies: new Map([["message:t", heldCopy(turn, "v1")]]) },
      LINE,
    );
    if (complete === null) throw new Error("Expected a complete answer");
    cache.remember(complete, LINE, NOTHING_HELD);
    expect(
      [...(cache.declare(LINE, new Set(["t"]))?.copies.values() ?? [])]
        .map(({ id, tag }) => ({ id, tag }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    ).toEqual([
      { id: "s", tag: "fresh" },
      { id: "t", tag: "v1" },
    ]);
  });

  it("re-charges an in-place rewrite from the rewritten record's copies alone", () => {
    const { cache } = cacheWith(RANGE_RECORD_CACHE_MAX_BYTES);
    const events = Array.from({ length: 3000 }, (_, i) =>
      turnEvent(`e-${i}`, "t"),
    );
    const before = turnMessage("t", "before");
    const after = turnMessage("t", "after");
    cache.remember(
      whole([before], events, "v1"),
      LINE,
      windowHolding([before, ...events]),
    );
    let visits = 0;
    const count = (): void => {
      visits += 1;
    };

    const recharged = cache.recharge(
      new Set(["t"]),
      countingLedger(windowHolding([before, ...events]), count),
      countingLedger(windowHolding([after, ...events]), count),
    );

    expect(visits).toBe(2);
    expect(recharged).toEqual(chargeOf([before]));
    expect(cache.settle(windowHolding([after, ...events]))).toEqual(recharged);
  });

  it("settles in full once a declaration it counted has ended", () => {
    const { cache, live } = cacheWith(RANGE_RECORD_CACHE_MAX_BYTES);
    const original = turnMessage("t", "one");
    cache.remember(whole([original], [], "v1"), LINE, NOTHING_HELD);
    const declared = cache.declare(LINE, new Set(["t"]));
    if (declared === null) throw new Error("Expected a declaration");
    live.push(declared);
    cache.remember(
      whole([turnMessage("t", "two")], [], "v2"),
      LINE,
      NOTHING_HELD,
    );
    expect(cache.settle(NOTHING_HELD)).toEqual(
      chargeOf([original, turnMessage("t", "two")]),
    );
    live.length = 0;
    expect(cache.recharge(new Set(), NOTHING_HELD, NOTHING_HELD)).toEqual(
      chargeOf([turnMessage("t", "two")]),
    );
  });
});
