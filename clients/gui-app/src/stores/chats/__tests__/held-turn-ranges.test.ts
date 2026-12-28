import { describe, expect, it } from "vitest";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import {
  projectTranscriptRows,
  type TranscriptRowDescriptor,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { RecordFingerprintMemo } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import { skeletonResumeBlockDigest } from "@traycer/protocol/persistence/chat-transcript/skeleton-resume";
import { HeldTurnRanges } from "../held-turn-ranges";
import {
  applyRangeResponse,
  evictTranscriptWindowToBudget,
  emptyTranscriptWindow,
  rangeRecordsInstalled,
  streamWindowMessage,
} from "../transcript-window";

const TURN = "turn-1";
function rowIdAt(rows: readonly TranscriptRowDescriptor[], ordinal: number) {
  const row = rows.at(ordinal);
  if (!row) throw new Error(`missing row ${ordinal}`);
  return row.rowId;
}
function fixture() {
  const assistant = messageSchema.parse({
    role: "assistant",
    messageId: "assistant-1",
    sender: {
      type: "agent",
      harnessId: "codex",
      agentId: "agent-1",
      displayName: null,
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocksVersion: 3,
    blocks: [
      {
        blockId: "text-a",
        timestamp: 1,
        status: "completed",
        type: "text",
        text: "before steer",
        providerNotice: null,
      },
      {
        blockId: "steer-1",
        timestamp: 1,
        status: "completed",
        type: "steer",
        queueItemId: "queue-1",
        messageId: "user-1",
        content: { type: "doc" },
        mode: "safe_point",
        sender: null,
      },
      {
        blockId: "text-b",
        timestamp: 1,
        status: "completed",
        type: "text",
        text: "after steer",
        providerNotice: null,
      },
    ],
    startedAt: 1,
    timestamp: 1,
    turnId: TURN,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    imageResolutions: [],
  });
  if (assistant.role !== "assistant")
    throw new Error("fixture assistant parsed as a user");
  const user = messageSchema.parse({
    role: "user",
    messageId: "user-1",
    sender: { type: "user", userId: "user-1" },
    message: { kind: "user", content: { type: "doc" } },
    timestamp: 1,
    sessionAnchor: null,
  });
  const messages = [assistant, user];
  const input = { chatId: "chat-1", activeTurnId: TURN, messages, events: [] };
  const rows = projectTranscriptRows(input);
  const skeleton = buildRowSkeleton(
    input,
    transcriptPreviewProjection,
    new RecordFingerprintMemo(),
  );
  const response = {
    requestId: "initial",
    epoch: 1,
    fromOrdinal: 0,
    rowIds: rows.slice(0, 1).map((row) => row.rowId),
    messages,
    events: [],
    rowContext: {},
    reachedStart: true,
    reachedEnd: false,
    heldTurn: {
      kind: "coverage" as const,
      generation: "seat-1",
      turnId: TURN,
      messageId: assistant.messageId,
      blocksVersion: 3,
      digest: skeletonResumeBlockDigest(skeleton),
      fromOrdinal: 0,
      count: rows.length,
    },
  };
  const before = {
    ...emptyTranscriptWindow(),
    epoch: 1,
    rowCount: rows.length,
    skeleton,
    skeletonComplete: true,
    indexRevisionRebuilding: false,
    skeletonStreamCoveredThrough: rows.length,
  };
  const seated = applyRangeResponse(before, response, TURN, null);
  return { assistant, messages, rows, skeleton, before, seated, response };
}

describe("HeldTurnRanges proof admission and reuse", () => {
  it("offers the earlier assistant slice, then declines after its ledger record is replaced", () => {
    const f = fixture();
    const earlier = messageSchema.parse({
      ...f.assistant,
      messageId: "assistant-earlier",
      blocksVersion: 2,
      blocks: [f.assistant.blocks[0]],
    });
    const current = messageSchema.parse({
      ...f.assistant,
      messageId: "assistant-current",
      blocksVersion: 3,
      blocks: f.assistant.blocks.slice(1),
    });
    if (earlier.role !== "assistant" || current.role !== "assistant") {
      throw new Error("split assistant fixtures did not parse as assistants");
    }

    const user = f.messages.find((message) => message.role === "user");
    if (!user) throw new Error("fixture is missing the steered user record");
    const messages = [earlier, current, user];
    const input = {
      chatId: "chat-1",
      activeTurnId: TURN,
      messages,
      events: [],
    };
    const rows = projectTranscriptRows(input);
    const skeleton = buildRowSkeleton(
      input,
      transcriptPreviewProjection,
      new RecordFingerprintMemo(),
    );
    expect(rows).toHaveLength(3);
    expect(skeleton).toHaveLength(3);

    const before = {
      ...emptyTranscriptWindow(),
      epoch: 1,
      rowCount: rows.length,
      skeleton,
      skeletonComplete: true,
      indexRevisionRebuilding: false,
      skeletonStreamCoveredThrough: rows.length,
    };
    const currentOrdinal = 2;
    const response = {
      requestId: "last-slice",
      epoch: 1,
      fromOrdinal: currentOrdinal,
      rowIds: [rowIdAt(rows, currentOrdinal)],
      messages,
      events: [],
      rowContext: {},
      reachedStart: false,
      reachedEnd: true,
      heldTurn: {
        kind: "coverage" as const,
        generation: "split-seat",
        turnId: TURN,
        messageId: current.messageId,
        blocksVersion: 3,
        digest: skeletonResumeBlockDigest(skeleton),
        fromOrdinal: 0,
        count: rows.length,
      },
    };
    const after = applyRangeResponse(before, response, TURN, null);
    const held = new HeldTurnRanges();
    held.certify(before, after, response, TURN);

    const offered = held.offer(
      after,
      "earlier-slice",
      { fromOrdinal: 0, toOrdinal: 2 },
      TURN,
    );
    if (!offered) throw new Error("expected earlier assistant slice offer");
    expect(offered).toMatchObject({
      generation: "split-seat",
      turnId: TURN,
      messageId: current.messageId,
      blocksVersion: 3,
      digest: skeletonResumeBlockDigest(skeleton.slice(0, 2)),
    });

    const changedRecords = {
      ...after.records,
      messages: new Map(after.records.messages),
    };
    const earlierEntry = changedRecords.messages.get(earlier.messageId);
    if (!earlierEntry)
      throw new Error("earlier assistant record was not installed");
    changedRecords.messages.set(earlier.messageId, {
      ...earlierEntry,
      record: {
        ...earlier,
        blocks: earlier.blocks.map((block) =>
          block.type === "text"
            ? { ...block, text: "edited before steer" }
            : block,
        ),
      },
    });
    const replaced = { ...after, records: changedRecords };

    expect(
      held.seat(
        replaced,
        {
          requestId: "earlier-slice",
          epoch: 1,
          fromOrdinal: 0,
          rowIds: [rowIdAt(rows, 0), rowIdAt(rows, 1)],
          messages: [],
          events: [],
          rowContext: {},
          reachedStart: true,
          reachedEnd: false,
          heldTurn: { ...offered, kind: "unchanged" },
        },
        TURN,
      ),
    ).toBeNull();
  });
  it("certifies an exact real turn, offers the remaining gap, and seats its unchanged answer", () => {
    const f = fixture();
    expect(f.rows).toHaveLength(3);
    expect(rangeRecordsInstalled(f.before, f.seated, f.messages, TURN)).toBe(
      true,
    );
    const held = new HeldTurnRanges();
    held.certify(f.before, f.seated, f.response, TURN);
    const offer = held.offer(
      f.seated,
      "asked-range",
      { fromOrdinal: 1, toOrdinal: 3 },
      TURN,
    );
    expect(offer).toMatchObject({
      generation: "seat-1",
      messageId: f.assistant.messageId,
      turnId: TURN,
      blocksVersion: 3,
    });
    if (!offer) throw new Error("expected offer");
    const seated = held.seat(
      f.seated,
      {
        requestId: "asked-range",
        epoch: 1,
        fromOrdinal: 1,
        rowIds: [rowIdAt(f.rows, 1), rowIdAt(f.rows, 2)],
        messages: [],
        events: [],
        rowContext: {},
        reachedStart: false,
        reachedEnd: true,
        heldTurn: { ...offer, kind: "unchanged" },
      },
      TURN,
    );
    expect(seated?.spans.some((item) => item.fromOrdinal === 1)).toBe(true);
  });

  it("declines stale versions, duplicates and a reindex, and clear drops pending offers", () => {
    const f = fixture();
    const held = new HeldTurnRanges();
    held.certify(f.before, f.seated, f.response, TURN);
    const offered = held.offer(
      f.seated,
      "r1",
      { fromOrdinal: 1, toOrdinal: 3 },
      TURN,
    );
    if (!offered) throw new Error("expected exact turn offer");
    const changed = {
      ...f.seated,
      records: {
        ...f.seated.records,
        messages: new Map(f.seated.records.messages),
      },
    };
    const record = changed.records.messages.get(f.assistant.messageId);
    if (!record) throw new Error("expected assistant in seated ledger");
    changed.records.messages.set(f.assistant.messageId, {
      ...record,
      record: { ...f.assistant, blocksVersion: 4 },
    });
    expect(
      held.seat(
        changed,
        {
          requestId: "r1",
          epoch: 1,
          fromOrdinal: 1,
          rowIds: [rowIdAt(f.rows, 1), rowIdAt(f.rows, 2)],
          messages: [],
          events: [],
          rowContext: {},
          reachedStart: false,
          reachedEnd: true,
          heldTurn: { ...offered, kind: "unchanged" },
        },
        TURN,
      ),
    ).toBeNull();
    expect(
      held.seat(
        changed,
        {
          requestId: "r1",
          epoch: 1,
          fromOrdinal: 1,
          rowIds: [rowIdAt(f.rows, 1), rowIdAt(f.rows, 2)],
          messages: [],
          events: [],
          rowContext: {},
          reachedStart: false,
          reachedEnd: true,
          heldTurn: { ...offered, kind: "unchanged" },
        },
        TURN,
      ),
    ).toBeNull();
    held.certify(f.before, f.seated, f.response, TURN);
    held.offer(f.seated, "r2", { fromOrdinal: 1, toOrdinal: 3 }, TURN);
    held.invalidate([{ type: "reindexed" }]);
    expect(
      held.seat(
        f.seated,
        {
          requestId: "r2",
          epoch: 1,
          fromOrdinal: 1,
          rowIds: [rowIdAt(f.rows, 1), rowIdAt(f.rows, 2)],
          messages: [],
          events: [],
          rowContext: {},
          reachedStart: false,
          reachedEnd: true,
          heldTurn: { ...offered, kind: "unchanged" },
        },
        TURN,
      ),
    ).toBeNull();
    held.clear();
    expect(
      held.offer(
        emptyTranscriptWindow(),
        "r3",
        { fromOrdinal: 0, toOrdinal: 1 },
        TURN,
      ),
    ).toBeUndefined();
  });

  it("preserves an untouched steer across a final text append and refuses the touched last row", () => {
    const f = fixture();
    const held = new HeldTurnRanges();
    held.certify(f.before, f.seated, f.response, TURN);
    expect(
      held.offer(
        f.seated,
        "before-steer",
        { fromOrdinal: 1, toOrdinal: 2 },
        TURN,
      ),
    ).toBeDefined();
    expect(
      held.offer(
        f.seated,
        "before-last",
        { fromOrdinal: 2, toOrdinal: 3 },
        TURN,
      ),
    ).toBeDefined();
    const appended = streamWindowMessage(
      f.seated,
      f.assistant.messageId,
      (message) =>
        message.role === "assistant"
          ? {
              ...message,
              blocksVersion: 4,
              blocks: [
                ...message.blocks,
                {
                  blockId: "final-append",
                  timestamp: 4,
                  status: "streaming",
                  type: "text",
                  text: "tail",
                  providerNotice: null,
                },
              ],
            }
          : message,
      null,
    ).window;
    expect(
      held.offer(
        appended,
        "untouched-steer",
        { fromOrdinal: 1, toOrdinal: 2 },
        TURN,
      ),
    ).toBeDefined();
    expect(
      held.offer(
        appended,
        "touched-last",
        { fromOrdinal: 2, toOrdinal: 3 },
        TURN,
      ),
    ).toBeUndefined();
  });

  it("cumulatively invalidates a late edited row while leaving the other covered row eligible", () => {
    const f = fixture();
    const held = new HeldTurnRanges();
    held.certify(f.before, f.seated, f.response, TURN);
    expect(
      held.offer(
        f.seated,
        "steer-positive",
        { fromOrdinal: 1, toOrdinal: 2 },
        TURN,
      ),
    ).toBeDefined();
    expect(
      held.offer(
        f.seated,
        "last-positive",
        { fromOrdinal: 2, toOrdinal: 3 },
        TURN,
      ),
    ).toBeDefined();
    const entry = f.skeleton.at(2);
    if (!entry) throw new Error("fixture is missing final row entry");
    held.invalidate([
      {
        type: "updated",
        entries: [
          { ordinal: 2, entry: { ...entry, bodyDigest: "late-result" } },
        ],
      },
    ]);
    expect(
      held.offer(
        f.seated,
        "steer-survives",
        { fromOrdinal: 1, toOrdinal: 2 },
        TURN,
      ),
    ).toBeDefined();
    expect(
      held.offer(
        f.seated,
        "edited-gap",
        { fromOrdinal: 2, toOrdinal: 3 },
        TURN,
      ),
    ).toBeUndefined();
    // Restoring equal bytes does not restore proof once the update was observed.
    held.invalidate([{ type: "updated", entries: [{ ordinal: 2, entry }] }]);
    expect(
      held.offer(
        f.seated,
        "restored-digest",
        { fromOrdinal: 2, toOrdinal: 3 },
        TURN,
      ),
    ).toBeUndefined();
  });

  it("drops a positive offer after eviction", () => {
    const f = fixture();
    const held = new HeldTurnRanges();
    held.certify(f.before, f.seated, f.response, TURN);
    expect(
      held.offer(
        f.seated,
        "before-eviction",
        { fromOrdinal: 1, toOrdinal: 2 },
        TURN,
      ),
    ).toBeDefined();
    const evicted = evictTranscriptWindowToBudget(f.seated, 1, null, []);
    expect(
      held.offer(
        evicted,
        "after-eviction",
        { fromOrdinal: 1, toOrdinal: 2 },
        TURN,
      ),
    ).toBeUndefined();
  });

  it("seats a correctly truncated prefix and rejects wrong truncation metadata", () => {
    const f = fixture();
    const held = new HeldTurnRanges();
    held.certify(f.before, f.seated, f.response, TURN);
    const offer = held.offer(
      f.seated,
      "good-truncation",
      { fromOrdinal: 1, toOrdinal: 3 },
      TURN,
    );
    if (!offer) throw new Error("expected prefix offer");
    const prefix = {
      requestId: "good-truncation",
      epoch: 1,
      fromOrdinal: 1,
      rowIds: [rowIdAt(f.rows, 1)],
      messages: [],
      events: [],
      rowContext: {},
      reachedStart: false,
      reachedEnd: false,
      truncatedAtOrdinal: 2,
      heldTurn: { ...offer, kind: "unchanged" as const },
    };
    expect(held.seat(f.seated, prefix, TURN)).not.toBeNull();

    const badHeld = new HeldTurnRanges();
    badHeld.certify(f.before, f.seated, f.response, TURN);
    const badOffer = badHeld.offer(
      f.seated,
      "bad-truncation",
      { fromOrdinal: 1, toOrdinal: 3 },
      TURN,
    );
    if (!badOffer) throw new Error("expected bad-prefix control offer");
    expect(
      badHeld.seat(
        f.seated,
        {
          ...prefix,
          requestId: "bad-truncation",
          truncatedAtOrdinal: 3,
          heldTurn: { ...badOffer, kind: "unchanged" },
        },
        TURN,
      ),
    ).toBeNull();
  });
});
