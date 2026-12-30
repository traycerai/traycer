import { describe, expect, it } from "vitest";
import {
  chatEventSchema,
  type ChatEvent,
} from "@traycer/protocol/persistence/epic/chat-events";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";
import type { TranscriptRowDescriptor } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  recordByteLength,
  RecordFingerprintMemo,
  type FingerprintedRecord,
  type RecordFingerprint,
} from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import {
  TRANSCRIPT_RANGE_ENVELOPE_RESERVE_BYTES,
  TRANSCRIPT_RANGE_MAX_BYTES,
  TRANSCRIPT_TAIL_MAX_BYTES,
  buildTranscriptRecordLookup,
  planTranscriptRange,
  planTranscriptTail,
  sliceTranscriptRange,
  sliceTranscriptTail,
  transcriptRecordSizesOf,
  transcriptRowWindowOf,
  type TranscriptRangeSlice,
  type TranscriptRecordSizes,
  type TranscriptTailSlice,
} from "@traycer/protocol/persistence/chat-transcript/read-range";

/**
 * `sliceTranscriptRange` is the read behind `loadRange`. These pin its boundary
 * behaviour - clamping, the deliberately-unclamped inverted span, the byte
 * budget's always-serve-one rule - plus the property that only exists because
 * rows are not records: several rows can share one record set, and the budget
 * must charge for it once.
 */

function makeUserMessage(fields: {
  messageId: string;
  timestamp: number;
  text?: string;
}): Message {
  return messageSchema.parse({
    role: "user",
    messageId: fields.messageId,
    sender: { type: "user", userId: "u-1" },
    message: {
      kind: "user",
      content: { type: "text", text: fields.text ?? fields.messageId },
    },
    timestamp: fields.timestamp,
    sessionAnchor: null,
  });
}

function makeEvent(fields: { eventId: string; timestamp: number }): ChatEvent {
  return chatEventSchema.parse({
    eventId: fields.eventId,
    type: "chat.forked",
    timestamp: fields.timestamp,
    clientActionId: null,
    actor: null,
    message: null,
    turnId: null,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: null,
  });
}

function userRow(message: Message): TranscriptRowDescriptor {
  return {
    rowId: message.messageId,
    createdAt: message.timestamp,
    source: { kind: "user", messageId: message.messageId },
    context: {},
  };
}

function forkRow(event: ChatEvent): TranscriptRowDescriptor {
  return {
    rowId: `forked-chat-link:${event.eventId}`,
    createdAt: event.timestamp,
    source: { kind: "forked-chat-link", eventId: event.eventId },
    context: {},
  };
}

/** Two slices of one turn - the many-rows-one-record-set shape. */
function sliceRows(
  turnKey: string,
  messageIds: readonly string[],
  createdAt: number,
): readonly TranscriptRowDescriptor[] {
  return [0, 1].map((chunkIndex) => ({
    rowId: `assistant:${turnKey}:part:${chunkIndex}`,
    createdAt,
    source: {
      kind: "assistant-slice" as const,
      turnKey,
      messageIds,
      blockIds: [],
      chunkIndex,
      split: true,
      synthesizedBoundary: false,
      decoratingEventIds: [],
      steeredMessageIds: [],
    },
    context: {},
  }));
}

function slice(
  rows: readonly TranscriptRowDescriptor[],
  messages: readonly Message[],
  events: readonly ChatEvent[],
  request: { fromOrdinal: number; toOrdinal: number; maxBytes: number },
): TranscriptRangeSlice {
  return sliceTranscriptRange(
    rows,
    buildTranscriptRecordLookup(messages, events),
    request,
    null,
  );
}

/**
 * What a row costs the budget: its records, its row id as a JSON array
 * element, and one separator byte each. Spelled out here rather than imported
 * so the tests state the accounting instead of restating the implementation -
 * if the two ever disagree, that is the bug.
 */
function rowCost(rowId: string, records: readonly Message[]): number {
  const idBytes = Buffer.byteLength(JSON.stringify(rowId), "utf8") + 1;
  return records.reduce(
    (total, record) => total + recordByteLength(record) + 1,
    idBytes,
  );
}

/** A budget that fits exactly these rows and nothing more. */
function budgetFor(
  rows: ReadonlyArray<{ rowId: string; records: readonly Message[] }>,
): number {
  return rows.reduce(
    (total, row) => total + rowCost(row.rowId, row.records),
    TRANSCRIPT_RANGE_ENVELOPE_RESERVE_BYTES,
  );
}

const M0 = makeUserMessage({ messageId: "m-0", timestamp: 10 });
const M1 = makeUserMessage({ messageId: "m-1", timestamp: 20 });
const M2 = makeUserMessage({ messageId: "m-2", timestamp: 30 });
const THREE = [M0, M1, M2];
const THREE_ROWS = THREE.map(userRow);

describe("sliceTranscriptRange", () => {
  it("returns an empty slice with reachedStart and reachedEnd true for an empty transcript", () => {
    const result = slice([], [], [], {
      fromOrdinal: 0,
      toOrdinal: 0,
      maxBytes: 1000,
    });

    expect(result).toEqual({
      fromOrdinal: 0,
      rowIds: [],
      incompleteRowIds: [],
      messages: [],
      events: [],
      rowContext: {},
      reachedStart: true,
      reachedEnd: true,
      truncatedAtOrdinal: undefined,
    });
  });

  it("treats toOrdinal as inclusive - {from:0,to:0} on a 3-row transcript serves exactly 1 row", () => {
    const result = slice(THREE_ROWS, THREE, [], {
      fromOrdinal: 0,
      toOrdinal: 0,
      maxBytes: 100_000,
    });

    expect(result.rowIds).toEqual(["m-0"]);
    expect(result.reachedStart).toBe(true);
    expect(result.reachedEnd).toBe(false);
  });

  it("sets reachedStart and reachedEnd true for a full-span request", () => {
    const result = slice(THREE_ROWS, THREE, [], {
      fromOrdinal: 0,
      toOrdinal: 2,
      maxBytes: 100_000,
    });

    expect(result.rowIds).toEqual(["m-0", "m-1", "m-2"]);
    expect(result.reachedStart).toBe(true);
    expect(result.reachedEnd).toBe(true);
  });

  it("sets reachedStart and reachedEnd false for a middle span", () => {
    const result = slice(THREE_ROWS, THREE, [], {
      fromOrdinal: 1,
      toOrdinal: 1,
      maxBytes: 100_000,
    });

    expect(result.fromOrdinal).toBe(1);
    expect(result.rowIds).toEqual(["m-1"]);
    expect(result.reachedStart).toBe(false);
    expect(result.reachedEnd).toBe(false);
  });

  it("a span entirely past the end is empty, NOT the last row clamped back", () => {
    // Previously this clamped `fromOrdinal` down and served row 2 while
    // reporting `fromOrdinal: 2` - an unsolicited row under an ordinal the
    // caller never asked for. The doc always said empty; the code did not.
    const result = slice(THREE_ROWS, THREE, [], {
      fromOrdinal: 10,
      toOrdinal: 20,
      maxBytes: 100_000,
    });

    expect(result.rowIds).toEqual([]);
    expect(result.messages).toEqual([]);
    expect(result.reachedStart).toBe(true);
    expect(result.reachedEnd).toBe(true);
  });

  it("clamps a toOrdinal past the end and sets reachedEnd true", () => {
    const result = slice(THREE_ROWS, THREE, [], {
      fromOrdinal: 1,
      toOrdinal: 99,
      maxBytes: 100_000,
    });

    expect(result.rowIds).toEqual(["m-1", "m-2"]);
    expect(result.incompleteRowIds).toEqual([]);
    expect(result.reachedEnd).toBe(true);
  });

  it("an inverted span yields an empty slice, because toOrdinal is NOT clamped up to fromOrdinal", () => {
    const result = slice(THREE_ROWS, THREE, [], {
      fromOrdinal: 2,
      toOrdinal: 0,
      maxBytes: 100_000,
    });

    expect(result.rowIds).toEqual([]);
    expect(result.fromOrdinal).toBe(2);
    expect(result.reachedEnd).toBe(false);
  });

  it("stops early under the byte budget, naming the first ordinal that did not fit, and clears reachedEnd even when the request named the last row", () => {
    const budget = budgetFor([
      { rowId: "m-0", records: [M0] },
      { rowId: "m-1", records: [M1] },
    ]);

    const result = slice(THREE_ROWS, THREE, [], {
      fromOrdinal: 0,
      toOrdinal: 2,
      maxBytes: budget,
    });

    expect(result.rowIds).toEqual(["m-0", "m-1"]);
    expect(result.truncatedAtOrdinal).toBe(2);
    expect(result.reachedEnd).toBe(false);
  });

  it("always serves a single record that alone exceeds maxBytes, over budget, rather than producing a permanent hole", () => {
    const huge = makeUserMessage({
      messageId: "m-huge",
      timestamp: 40,
      text: "x".repeat(5_000),
    });
    const rows = [userRow(huge)];

    const result = slice(rows, [huge], [], {
      fromOrdinal: 0,
      toOrdinal: 0,
      maxBytes: 10,
    });

    expect(result.rowIds).toEqual(["m-huge"]);
    expect(result.messages).toEqual([huge]);
  });

  it("rowIds keep the interleaved row order while messages and events split into their own arrays", () => {
    const event = makeEvent({ eventId: "e-1", timestamp: 15 });
    const rows = [userRow(M0), forkRow(event), userRow(M1)];

    const result = slice(rows, [M0, M1], [event], {
      fromOrdinal: 0,
      toOrdinal: 2,
      maxBytes: 100_000,
    });

    expect(result.rowIds).toEqual(["m-0", "forked-chat-link:e-1", "m-1"]);
    expect(result.messages.map((m) => m.messageId)).toEqual(["m-0", "m-1"]);
    expect(result.events.map((e) => e.eventId)).toEqual(["e-1"]);
  });
});

describe("shared record sets", () => {
  it("sends a turn's records ONCE for all of its slices", () => {
    const turnRows = sliceRows("t-1", ["m-0", "m-1"], 10);

    const result = slice(turnRows, [M0, M1], [], {
      fromOrdinal: 0,
      toOrdinal: 1,
      maxBytes: 100_000,
    });

    expect(result.rowIds).toEqual([
      "assistant:t-1:part:0",
      "assistant:t-1:part:1",
    ]);
    // Two rows, one record set. Sending it per-slice would multiply the largest
    // bodies in a transcript by the number of steers in them.
    expect(result.messages.map((m) => m.messageId)).toEqual(["m-0", "m-1"]);
  });

  it("charges the budget once for a shared record set, so a second slice is free", () => {
    const turnRows = sliceRows("t-1", ["m-0", "m-1"], 10);
    // Exactly enough for the turn's records once, plus BOTH row ids. If the
    // second slice were charged for the records again it would not fit, and
    // the span would truncate at ordinal 1.
    const budget = budgetFor([
      { rowId: "assistant:t-1:part:0", records: [M0, M1] },
      { rowId: "assistant:t-1:part:1", records: [] },
    ]);

    const result = slice(turnRows, [M0, M1], [], {
      fromOrdinal: 0,
      toOrdinal: 1,
      maxBytes: budget,
    });

    expect(result.rowIds).toHaveLength(2);
    expect(result.truncatedAtOrdinal).toBeUndefined();
    expect(result.reachedEnd).toBe(true);
  });

  it("keeps a row whose record the authority no longer holds, rather than shifting every later ordinal", () => {
    const rows = [userRow(M0), userRow(M1)];

    // `m-1` is named by a row but missing from the lookup - a branch edit that
    // raced the read. The row keeps its ordinal and arrives body-less.
    const result = slice(rows, [M0], [], {
      fromOrdinal: 0,
      toOrdinal: 1,
      maxBytes: 100_000,
    });

    expect(result.rowIds).toEqual(["m-0", "m-1"]);
    expect(result.messages.map((m) => m.messageId)).toEqual(["m-0"]);
  });

  it("re-measures a shared message on each plan as it grows or shrinks", () => {
    const turnRows = sliceRows("t-1", ["m-0", "m-1"], 10);
    const rangeRows = [...turnRows, userRow(M2)];
    const tailRows = [userRow(M2), ...turnRows];
    const states = [
      M0,
      makeUserMessage({
        messageId: "m-0",
        timestamp: 10,
        text: "x".repeat(200),
      }),
      makeUserMessage({ messageId: "m-0", timestamp: 10, text: "x" }),
    ];

    for (const shared of states) {
      const rangeExact = budgetFor([
        { rowId: turnRows[0].rowId, records: [shared, M1] },
        { rowId: turnRows[1].rowId, records: [] },
        { rowId: "m-2", records: [M2] },
      ]);
      expect(
        slice(rangeRows, [shared, M1, M2], [], {
          fromOrdinal: 0,
          toOrdinal: 2,
          maxBytes: rangeExact,
        }).rowIds,
      ).toHaveLength(3);
      expect(
        slice(rangeRows, [shared, M1, M2], [], {
          fromOrdinal: 0,
          toOrdinal: 2,
          maxBytes: rangeExact - 1,
        }).rowIds,
      ).toHaveLength(2);

      const tailExact = tailBudgetFor([
        { rowId: turnRows[1].rowId, records: [shared, M1] },
        { rowId: turnRows[0].rowId, records: [] },
        { rowId: "m-2", records: [M2] },
      ]);
      expect(
        tail(tailRows, [shared, M1, M2], [], tailExact).rowIds,
      ).toHaveLength(3);
      expect(
        tail(tailRows, [shared, M1, M2], [], tailExact - 1).rowIds,
      ).toHaveLength(2);
    }
  });
});

describe("oversized turn continuity", () => {
  const huge = makeUserMessage({
    messageId: "huge-turn-message",
    timestamp: 1,
    text: "x".repeat(TRANSCRIPT_RANGE_MAX_BYTES + 1),
  });
  const decor = makeEvent({ eventId: "turn-decor", timestamp: 2 });
  function turnSlice(
    turnKey: string,
    chunkIndex: number,
  ): TranscriptRowDescriptor {
    return {
      rowId: `assistant:${turnKey}:part:${chunkIndex}`,
      createdAt: 1,
      source: {
        kind: "assistant-slice",
        turnKey,
        messageIds: [huge.messageId],
        blockIds: [],
        chunkIndex,
        split: true,
        synthesizedBoundary: false,
        decoratingEventIds: [decor.eventId],
        steeredMessageIds: [M0.messageId],
      },
      context: {},
    };
  }
  const turnSlices = Array.from({ length: 19 }, (_, i) =>
    turnSlice("turn-1", i),
  );
  const steer: TranscriptRowDescriptor = {
    rowId: M0.messageId,
    createdAt: 1,
    source: {
      kind: "steer",
      turnKey: "turn-1",
      messageIds: [huge.messageId],
      steeredMessageId: M0.messageId,
      steeredMessageIds: [M0.messageId],
      blockId: "block-1",
      queueItemId: "queue-1",
    },
    context: {},
  };
  const request = {
    fromOrdinal: 0,
    toOrdinal: 99,
    maxBytes: TRANSCRIPT_RANGE_MAX_BYTES,
  };

  it("serves 20 contiguous rows starting with a steer, then stops at another turn", () => {
    const rows = [steer, ...turnSlices, turnSlice("turn-2", 0)];
    const result = slice(rows, [huge, M0], [decor], request);

    expect(result.rowIds).toEqual(rows.slice(0, 20).map((row) => row.rowId));
    expect(result.messages).toEqual([huge, M0]);
    expect(result.events).toEqual([decor]);
    expect(result.incompleteRowIds).toEqual([]);
    expect(result.truncatedAtOrdinal).toBe(20);
    expect(result.reachedEnd).toBe(false);
  });

  it("starts on an assistant slice and stops before a sibling introducing a message", () => {
    const extra: TranscriptRowDescriptor = {
      ...steer,
      rowId: M1.messageId,
      source: {
        kind: "steer",
        turnKey: "turn-1",
        messageIds: [huge.messageId],
        steeredMessageId: M1.messageId,
        steeredMessageIds: [M0.messageId, M1.messageId],
        blockId: "block-2",
        queueItemId: "queue-2",
      },
    };
    const result = slice(
      [turnSlices[0], steer, extra],
      [huge, M0, M1],
      [decor],
      request,
    );

    expect(result.rowIds).toEqual([turnSlices[0].rowId, steer.rowId]);
    expect(result.messages).toEqual([huge, M0]);
    expect(result.events).toEqual([decor]);
    expect(result.truncatedAtOrdinal).toBe(2);
  });

  it("bounds the total extra bytes for sibling ids, context and decoration", () => {
    const rows = turnSlices.slice(0, 3).map((row, index) => ({
      ...row,
      rowId: `${index}:${"x".repeat(8_000)}`,
      context: { legacyRowAnchorAt: 7 },
    }));
    const result = slice([steer, ...rows], [huge, M0], [decor], request);

    expect(result.rowIds).toEqual([steer.rowId, rows[0].rowId, rows[1].rowId]);
    expect(result.rowContext).toEqual({
      [rows[0].rowId]: rows[0].context,
      [rows[1].rowId]: rows[1].context,
    });
    expect(result.events).toEqual([decor]);
    expect(result.truncatedAtOrdinal).toBe(3);
  });

  it("does not extend an incomplete first row or include an incomplete sibling", () => {
    const missingFirst = slice(
      [steer, ...turnSlices],
      [huge],
      [decor],
      request,
    );
    expect(missingFirst.rowIds).toEqual([steer.rowId]);
    expect(missingFirst.incompleteRowIds).toEqual([steer.rowId]);
    expect(missingFirst.truncatedAtOrdinal).toBe(1);

    const missingDecor = slice([steer, ...turnSlices], [huge, M0], [], request);
    expect(missingDecor.rowIds).toEqual([steer.rowId]);
    expect(missingDecor.truncatedAtOrdinal).toBe(1);
  });

  it("keeps ordinary smaller client budgets strict after the first row", () => {
    const result = slice([steer, ...turnSlices], [huge, M0], [decor], {
      ...request,
      maxBytes: 10_000,
    });

    expect(result.rowIds).toEqual([steer.rowId]);
    expect(result.truncatedAtOrdinal).toBe(1);

    const smallRows = sliceRows("small-turn", [M0.messageId], 1);
    const small = slice(smallRows, [M0], [], {
      ...request,
      maxBytes: 10,
    });
    expect(small.rowIds).toEqual([smallRows[0].rowId]);
    expect(small.truncatedAtOrdinal).toBe(1);
  });
});

describe("the frame ceiling", () => {
  /**
   * Encodes the slice exactly as `chatRangeResponseSchema` puts it on the wire,
   * so the assertion measures the FRAME rather than the records inside it.
   * `requestId` is at its schema maximum, which is the worst case the host has
   * to survive because the client picks it.
   */
  function encodedFrameBytes(result: TranscriptRangeSlice): number {
    return Buffer.byteLength(
      JSON.stringify({
        requestId: "r".repeat(128),
        epoch: 4_294_967_295,
        fromOrdinal: result.fromOrdinal,
        rowIds: result.rowIds,
        messages: result.messages,
        events: result.events,
        reachedStart: result.reachedStart,
        reachedEnd: result.reachedEnd,
        ...(result.truncatedAtOrdinal === undefined
          ? {}
          : { truncatedAtOrdinal: result.truncatedAtOrdinal }),
      }),
      "utf8",
    );
  }

  /**
   * The review's measured shape: 4,378 records averaging ~273 encoded bytes,
   * which came to a 1,196,401-byte frame under the old accounting. The padding
   * is what makes each record that size - an unpadded fixture is small enough
   * that 4,378 of them fit inside 1 MiB, and the test would then pass without
   * ever exercising the ceiling.
   */
  function manySmallRows(count: number): {
    readonly rows: readonly TranscriptRowDescriptor[];
    readonly messages: readonly Message[];
  } {
    const messages = Array.from({ length: count }, (_unused, index) =>
      makeUserMessage({
        messageId: `m-${index}`,
        timestamp: index,
        text: `row ${index} ${"x".repeat(140)}`,
      }),
    );
    return { rows: messages.map(userRow), messages };
  }

  it("keeps the ENCODED frame under the relay threshold for thousands of small rows", () => {
    // The cold review's exact measurement: 4,378 small records under a 1 MiB
    // budget produced a 1,196,401-byte frame - 148 KB past the threshold, with
    // no oversized record anywhere in it - because the budget counted only
    // `JSON.stringify(record)` and ignored the row ids, the separators and the
    // envelope. This is the assertion that was missing.
    const { rows, messages } = manySmallRows(4_378);

    const result = slice(rows, messages, [], {
      fromOrdinal: 0,
      toOrdinal: rows.length - 1,
      maxBytes: TRANSCRIPT_RANGE_MAX_BYTES,
    });

    expect(encodedFrameBytes(result)).toBeLessThanOrEqual(
      TRANSCRIPT_RANGE_MAX_BYTES,
    );
    // Truncation is the mechanism: it must have stopped early rather than
    // served everything and happened to fit.
    expect(result.truncatedAtOrdinal).toBeDefined();
    expect(result.rowIds.length).toBeLessThan(rows.length);
  });

  it("clamps a client budget larger than the invariant instead of trusting it", () => {
    const { rows, messages } = manySmallRows(4_378);

    const result = slice(rows, messages, [], {
      fromOrdinal: 0,
      toOrdinal: rows.length - 1,
      // A client asking for 64 MiB is not a reason to emit a 64 MiB frame.
      maxBytes: 64 * 1024 * 1024,
    });

    expect(encodedFrameBytes(result)).toBeLessThanOrEqual(
      TRANSCRIPT_RANGE_MAX_BYTES,
    );
  });

  it("charges the row id, so ids alone cannot push the frame over", () => {
    // Same records, ids two orders of magnitude longer. If row ids were free
    // the two slices would serve the same number of rows and the second frame
    // would be far larger.
    const { messages } = manySmallRows(4_378);
    const shortIdRows = messages.map(userRow);
    const longIdRows: TranscriptRowDescriptor[] = messages.map((message) => ({
      rowId: `${message.messageId}:${"x".repeat(200)}`,
      createdAt: message.timestamp,
      source: { kind: "user", messageId: message.messageId },
      context: {},
    }));

    const request = {
      fromOrdinal: 0,
      toOrdinal: messages.length - 1,
      maxBytes: TRANSCRIPT_RANGE_MAX_BYTES,
    };
    const short = slice(shortIdRows, messages, [], request);
    const long = slice(longIdRows, messages, [], request);

    expect(long.rowIds.length).toBeLessThan(short.rowIds.length);
    expect(encodedFrameBytes(long)).toBeLessThanOrEqual(
      TRANSCRIPT_RANGE_MAX_BYTES,
    );
  });

  it("still serves one oversized row over budget - a permanent hole is worse than a late frame", () => {
    const huge = makeUserMessage({
      messageId: "m-huge",
      timestamp: 1,
      text: "x".repeat(2 * 1024 * 1024),
    });

    const result = slice([userRow(huge)], [huge], [], {
      fromOrdinal: 0,
      toOrdinal: 0,
      maxBytes: TRANSCRIPT_RANGE_MAX_BYTES,
    });

    expect(result.rowIds).toEqual(["m-huge"]);
    expect(encodedFrameBytes(result)).toBeGreaterThan(
      TRANSCRIPT_RANGE_MAX_BYTES,
    );
  });
});

/**
 * A tail budget that fits exactly these rows and nothing more.
 *
 * No envelope reserve, unlike {@link budgetFor}: the tail does not own a frame,
 * it is one field of a snapshot, and `TRANSCRIPT_TAIL_MAX_BYTES` is already
 * only a quarter of the frame ceiling precisely so the rest of the snapshot
 * has room. Adding a second reserve here would be double-counting.
 */
function tailBudgetFor(
  rows: ReadonlyArray<{ rowId: string; records: readonly Message[] }>,
): number {
  const incompleteRowIdsFixedBytes =
    Buffer.byteLength(JSON.stringify("incompleteRowIds"), "utf8") + 4;
  return (
    incompleteRowIdsFixedBytes +
    rows.reduce((total, row) => total + rowCost(row.rowId, row.records), 0)
  );
}

function tail(
  rows: readonly TranscriptRowDescriptor[],
  messages: readonly Message[],
  events: readonly ChatEvent[],
  maxBytes: number,
): TranscriptTailSlice {
  return sliceTranscriptTail(
    rows,
    buildTranscriptRecordLookup(messages, events),
    maxBytes,
    null,
  );
}

/**
 * A memo whose entries deliberately disagree with the real encoding.
 *
 * The point is to make the SOURCE of the number observable. Every honest
 * `byteLength` the memo could return is by construction the same number
 * `recordByteLength` computes - that is the invariant the memo is built on - so
 * a tail that ignored the memo entirely would still produce identical output
 * for every realistic input, and no assertion over real records could tell the
 * two apart. Inflating one record's entry is the only way to prove which of the
 * two the budget is actually spending.
 */
class InflatedByteLengthMemo extends RecordFingerprintMemo {
  constructor(
    private readonly inflatedMessageId: string,
    private readonly extraBytes: number,
  ) {
    super();
  }

  override lookup(record: FingerprintedRecord): RecordFingerprint {
    const honest = super.lookup(record);
    const isInflatedRecord =
      "messageId" in record && record.messageId === this.inflatedMessageId;
    return isInflatedRecord
      ? { ...honest, byteLength: honest.byteLength + this.extraBytes }
      : honest;
  }
}

/**
 * The tail is the one budgeted read with a HARD ceiling.
 *
 * `sliceTranscriptRange` serves an over-budget first row rather than leave a
 * permanent hole, because a `range` response is ordered against nothing. A
 * snapshot has no such protection - it is ordered against every delta after it,
 * and a re-snapshot is not even first on the wire - so the tail must be willing
 * to come back EMPTY and let `loadRange` do the work.
 */
describe("sliceTranscriptTail", () => {
  it("charges records through the memo, not through recordByteLength", () => {
    // The tail runs once per rebuild of the host's transcript view - which is
    // once per COMMIT of a live chat, not once per snapshot - immediately after
    // the skeleton has fingerprinted every record in the transcript through
    // this same memo. Reading the entries the skeleton just wrote is the whole
    // point; a tail that called `recordByteLength` would re-encode up to
    // `TRANSCRIPT_TAIL_MAX_BYTES` of records per commit to recompute numbers it
    // already had.
    //
    // A budget sized to fit exactly the last two rows honestly. The memo then
    // reports `m-1` as much larger than it is, so a tail spending the memo's
    // numbers can no longer afford it and cuts to one row; a tail spending
    // `recordByteLength` still fits both and this row fails.
    const exactBudgetForTwo = tailBudgetFor([
      { rowId: "m-1", records: [M1] },
      { rowId: "m-2", records: [M2] },
    ]);
    const memo = new InflatedByteLengthMemo("m-1", 1_000);

    const slice = sliceTranscriptTail(
      THREE_ROWS,
      buildTranscriptRecordLookup(THREE, []),
      exactBudgetForTwo,
      memo,
    );

    expect(slice.rowIds).toEqual(["m-2"]);
    expect(slice.fromOrdinal).toBe(2);
    expect(slice.messages.map((message) => message.messageId)).toEqual(["m-2"]);

    // The control, same rows and same budget with no memo: the honest
    // measurement fits both, so the cut above is the memo's doing and not the
    // budget merely being too small.
    expect(tail(THREE_ROWS, THREE, [], exactBudgetForTwo).rowIds).toEqual([
      "m-1",
      "m-2",
    ]);
  });

  it("takes the last rows that fit, not the first", () => {
    const exactBudget = tailBudgetFor([
      { rowId: "m-1", records: [M1] },
      { rowId: "m-2", records: [M2] },
    ]);
    const result = tail(THREE_ROWS, THREE, [], exactBudget);

    expect(result.rowIds).toEqual(["m-1", "m-2"]);
    expect(result.fromOrdinal).toBe(1);
    expect(result.messages.map((message) => message.messageId)).toEqual([
      "m-1",
      "m-2",
    ]);
    expect(tail(THREE_ROWS, THREE, [], exactBudget - 1).rowIds).toEqual([
      "m-2",
    ]);
  });

  it("returns the whole transcript when it fits, anchored at ordinal 0", () => {
    const result = tail(THREE_ROWS, THREE, [], TRANSCRIPT_TAIL_MAX_BYTES);

    expect(result.rowIds).toEqual(["m-0", "m-1", "m-2"]);
    expect(result.fromOrdinal).toBe(0);
  });

  it("carries the served rows' projection context, and charges it", () => {
    // The tail is the one hydration nothing ever repairs: the planner counts
    // these rows hydrated, so no range is ever asked for them and a wrong
    // elapsed time or profile label persists until they are evicted.
    const withContext: readonly TranscriptRowDescriptor[] = THREE_ROWS.map(
      (row) =>
        row.rowId === "m-2"
          ? { ...row, context: { legacyRowAnchorAt: 7 } }
          : row,
    );
    const result = tail(withContext, THREE, [], TRANSCRIPT_TAIL_MAX_BYTES);

    expect(result.rowContext).toEqual({ "m-2": { legacyRowAnchorAt: 7 } });

    // The ceiling is HARD here, so an uncounted field would push a snapshot
    // past the frame invariant with no over-budget exception to fall back on.
    const budgetForTwo = tailBudgetFor([
      { rowId: "m-1", records: [M1] },
      { rowId: "m-2", records: [M2] },
    ]);
    expect(tail(THREE_ROWS, THREE, [], budgetForTwo).rowIds).toEqual([
      "m-1",
      "m-2",
    ]);
    expect(tail(withContext, THREE, [], budgetForTwo).rowIds).toEqual(["m-2"]);
  });

  it("returns an EMPTY tail rather than break the ceiling for one huge row", () => {
    // The whole reason this is not `sliceTranscriptRange` with a flag. The
    // client paints one round trip later for this chat; the alternative is an
    // oversized snapshot the relay can reorder against the deltas that follow.
    const huge = makeUserMessage({
      messageId: "m-huge",
      timestamp: 1,
      text: "x".repeat(2 * 1024 * 1024),
    });

    const result = tail([userRow(huge)], [huge], [], TRANSCRIPT_TAIL_MAX_BYTES);

    expect(result.rowIds).toEqual([]);
    expect(result.messages).toEqual([]);
    // `rows.length`, so a client can seat an empty tail against the skeleton
    // without a special case for "nothing hydrated".
    expect(result.fromOrdinal).toBe(1);
  });

  it("abandons the rows BEFORE an unfittable last row, because the tail is contiguous", () => {
    // Walking backward, the huge row is hit first and stops the walk - so the
    // tail is empty even though earlier rows would have fit. That is the
    // honest consequence of a contiguous tail, and it is pinned here so a
    // future change to skip-and-continue is a deliberate decision.
    const huge = makeUserMessage({
      messageId: "m-huge",
      timestamp: 40,
      text: "x".repeat(2 * 1024 * 1024),
    });
    const rows = [...THREE_ROWS, userRow(huge)];

    const result = tail(rows, [...THREE, huge], [], TRANSCRIPT_TAIL_MAX_BYTES);

    expect(result.rowIds).toEqual([]);
    expect(result.fromOrdinal).toBe(4);
  });

  it("clamps a caller asking for more than the tail budget", () => {
    const wide = Array.from({ length: 400 }, (unused, index) =>
      makeUserMessage({
        messageId: `w-${index}`,
        timestamp: index,
        text: "y".repeat(4_000),
      }),
    );

    const result = tail(wide.map(userRow), wide, [], 64 * 1024 * 1024);

    // Charged separately, because `rowIds` and `messages` are NOT parallel -
    // this file proves it twice over, deduplicating a record set shared across
    // rows and omitting one the lookup no longer holds. Pairing them by index
    // happens to hold for this fixture's one-record-per-row shape, and would
    // start measuring `undefined` the moment that stopped being true.
    const spent =
      result.rowIds.reduce((total, rowId) => total + rowCost(rowId, []), 0) +
      result.messages.reduce(
        (total, message) => total + recordByteLength(message) + 1,
        0,
      );
    expect(spent).toBeLessThanOrEqual(TRANSCRIPT_TAIL_MAX_BYTES);
    expect(result.rowIds.length).toBeLessThan(wide.length);
  });

  it("is empty for an empty transcript, anchored at 0", () => {
    const result = tail([], [], [], TRANSCRIPT_TAIL_MAX_BYTES);

    expect(result.rowIds).toEqual([]);
    expect(result.fromOrdinal).toBe(0);
  });

  it("charges a shared record set once across the rows that share it", () => {
    const rows = sliceRows("turn-1", [M0.messageId], 10);

    const result = tail(
      rows,
      [M0],
      [],
      tailBudgetFor([
        { rowId: rows[0].rowId, records: [M0] },
        { rowId: rows[1].rowId, records: [] },
      ]),
    );

    expect(result.rowIds).toEqual([rows[0].rowId, rows[1].rowId]);
    expect(result.messages).toEqual([M0]);
  });
});

function makeTurnEvent(fields: {
  eventId: string;
  type: ChatEvent["type"];
  turnId: string | null;
  timestamp: number;
}): ChatEvent {
  return chatEventSchema.parse({
    eventId: fields.eventId,
    type: fields.type,
    timestamp: fields.timestamp,
    turnId: fields.turnId,
    clientActionId: null,
    actor: null,
    message: null,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: null,
  });
}

/**
 * A row is not only what it is built from.
 *
 * The renderer folds a turn's `turn.*` into its elapsed counter and its
 * `checkpoint.captured` into the restore affordance, by scanning the WHOLE
 * event array — which is exactly what a windowed client stops having. So the
 * ids travel with the row, and the range must actually carry the bodies.
 *
 * The failure this prevents is the quietest kind: hydration reports success and
 * the row renders with no duration and no restore point, looking merely poorer
 * rather than broken.
 */
describe("assistant rows carry the events that decorate them", () => {
  const TURN_KEY = "turn-1";
  const STARTED = makeTurnEvent({
    eventId: "e-started",
    type: "turn.started",
    turnId: TURN_KEY,
    timestamp: 5,
  });
  const CHECKPOINT = makeTurnEvent({
    eventId: "e-checkpoint",
    type: "checkpoint.captured",
    turnId: TURN_KEY,
    timestamp: 7,
  });
  const OTHER_TURN = makeTurnEvent({
    eventId: "e-other",
    type: "turn.started",
    turnId: "turn-2",
    timestamp: 9,
  });

  function decoratedRows(): readonly TranscriptRowDescriptor[] {
    return sliceRows(TURN_KEY, [M0.messageId], 10).map((row) => {
      if (row.source.kind !== "assistant-slice")
        throw new Error("expected slice");
      return {
        ...row,
        source: {
          ...row.source,
          decoratingEventIds: [STARTED.eventId, CHECKPOINT.eventId],
        },
      };
    });
  }

  it("serves a row's turn-lifecycle and checkpoint events with its records", () => {
    const rows = decoratedRows();

    const result = slice(rows, [M0], [STARTED, CHECKPOINT, OTHER_TURN], {
      fromOrdinal: 0,
      toOrdinal: 0,
      maxBytes: TRANSCRIPT_RANGE_MAX_BYTES,
    });

    expect(result.events.map((event) => event.eventId)).toEqual([
      "e-started",
      "e-checkpoint",
    ]);
    expect(result.messages.map((message) => message.messageId)).toEqual([
      "m-0",
    ]);
  });

  it("does not leak another turn's events into the span", () => {
    const rows = decoratedRows();

    const result = slice(rows, [M0], [STARTED, CHECKPOINT, OTHER_TURN], {
      fromOrdinal: 0,
      toOrdinal: 1,
      maxBytes: TRANSCRIPT_RANGE_MAX_BYTES,
    });

    expect(result.events.map((event) => event.eventId)).not.toContain(
      "e-other",
    );
  });

  function countingSizes(): {
    readonly sizes: TranscriptRecordSizes;
    readonly calls: { readonly messages: string[]; readonly events: string[] };
  } {
    const inner = transcriptRecordSizesOf(
      buildTranscriptRecordLookup([M0, M1], [STARTED, CHECKPOINT]),
      null,
    );
    const messages: string[] = [];
    const events: string[] = [];
    return {
      sizes: {
        messageBytes: (id) => (messages.push(id), inner.messageBytes(id)),
        eventBytes: (id) => (events.push(id), inner.eventBytes(id)),
      },
      calls: { messages, events },
    };
  }

  it("charges a turn's decorating events once across its slices", () => {
    // Both slices name the same ids; the dedup that makes a shared record set
    // free has to cover events too, or a heavily-split turn looks unfetchable.
    const rows = decoratedRows();

    const result = slice(rows, [M0], [STARTED, CHECKPOINT], {
      fromOrdinal: 0,
      toOrdinal: 1,
      maxBytes: TRANSCRIPT_RANGE_MAX_BYTES,
    });

    expect(result.rowIds).toHaveLength(2);
    expect(result.events).toHaveLength(2);

    const counted = countingSizes();
    planTranscriptRange(
      transcriptRowWindowOf([...rows, userRow(M1)]),
      counted.sizes,
      { fromOrdinal: 0, toOrdinal: 2, maxBytes: TRANSCRIPT_RANGE_MAX_BYTES },
    );
    expect(counted.calls).toEqual({
      messages: [M0.messageId, M1.messageId],
      events: [STARTED.eventId, CHECKPOINT.eventId],
    });
  });

  it("carries them in the snapshot tail too, not only in a range", () => {
    const rows = decoratedRows();

    const result = tail(
      rows,
      [M0],
      [STARTED, CHECKPOINT],
      TRANSCRIPT_TAIL_MAX_BYTES,
    );

    expect(result.events.map((event) => event.eventId)).toEqual([
      "e-started",
      "e-checkpoint",
    ]);

    const counted = countingSizes();
    planTranscriptTail(
      transcriptRowWindowOf([userRow(M1), ...rows]),
      counted.sizes,
      TRANSCRIPT_TAIL_MAX_BYTES,
    );
    expect(counted.calls).toEqual({
      messages: [M0.messageId, M1.messageId],
      events: [STARTED.eventId, CHECKPOINT.eventId],
    });
  });
});

/**
 * A row that under-reports the records it needs is the failure `rowRecordIds`
 * exists to prevent: hydration reports success and the row renders blank, and
 * nothing retries because the span says the ordinal is hydrated.
 */
describe("a row's records are enumerated, not inferred", () => {
  it("serves the triggering user record with a synthesized stopped row", () => {
    const user = makeUserMessage({ messageId: "m-1", timestamp: 10 });
    const stopped = makeEvent({ eventId: "e-1", timestamp: 11 });
    const row: TranscriptRowDescriptor = {
      rowId: "assistant:t-1",
      createdAt: 11,
      source: {
        kind: "stopped-turn",
        turnKey: "t-1",
        eventId: "e-1",
        triggeringMessageId: "m-1",
      },
      context: {},
    };

    const slice = sliceTranscriptRange(
      [row],
      buildTranscriptRecordLookup([user], [stopped]),
      { fromOrdinal: 0, toOrdinal: 0, maxBytes: TRANSCRIPT_RANGE_MAX_BYTES },
      null,
    );

    expect(slice.rowIds).toEqual(["assistant:t-1"]);
    expect(slice.incompleteRowIds).toEqual([]);
    expect(slice.events.map((event) => event.eventId)).toEqual(["e-1"]);
    expect(slice.messages.map((message) => message.messageId)).toEqual(["m-1"]);
  });

  it("still serves the row when the triggering record was branched away", () => {
    // A row naming a record the authority no longer holds is served without it
    // rather than dropped - a hole in the ids would shift every later ordinal.
    const stopped = makeEvent({ eventId: "e-1", timestamp: 11 });
    const row: TranscriptRowDescriptor = {
      rowId: "assistant:t-1",
      createdAt: 11,
      source: {
        kind: "stopped-turn",
        turnKey: "t-1",
        eventId: "e-1",
        triggeringMessageId: "m-gone",
      },
      context: {},
    };

    const slice = sliceTranscriptRange(
      [row],
      buildTranscriptRecordLookup([], [stopped]),
      { fromOrdinal: 0, toOrdinal: 0, maxBytes: TRANSCRIPT_RANGE_MAX_BYTES },
      null,
    );

    expect(slice.rowIds).toEqual(["assistant:t-1"]);
    expect(slice.incompleteRowIds).toEqual(["assistant:t-1"]);
    expect(slice.messages).toEqual([]);
  });
});

describe("imported-chat marker rows", () => {
  it("hydrates the marker's event and nothing else - the row the windowed line used to lose", () => {
    const imported = chatEventSchema.parse({
      eventId: "e-import",
      type: "chat.imported",
      timestamp: 9_000,
      clientActionId: null,
      actor: null,
      message: null,
      turnId: null,
      messageId: null,
      queueItemId: null,
      approvalId: null,
      blockId: null,
      severity: "info",
      metadata: {
        sourceProvider: "claude",
        nativeSessionId: "native-1",
        importedAt: 9_000,
        sourceCwd: "/repo",
      },
    });
    const marker: TranscriptRowDescriptor = {
      rowId: "imported-chat-marker:e-import",
      createdAt: imported.timestamp,
      source: { kind: "imported-chat-marker", eventId: imported.eventId },
      context: {},
    };

    const result = slice([marker, userRow(M0)], [M0], [imported], {
      fromOrdinal: 0,
      toOrdinal: 0,
      maxBytes: 100_000,
    });

    expect(result.rowIds).toEqual(["imported-chat-marker:e-import"]);
    expect(result.messages).toEqual([]);
    expect(result.events.map((e) => e.eventId)).toEqual(["e-import"]);
  });
});
