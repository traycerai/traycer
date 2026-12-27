import { describe, expect, it, vi } from "vitest";
import type { TranscriptFoldUnit } from "@traycer/protocol/persistence/chat-transcript/row-projection-fold-state";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  chatEventSchema,
  type ChatEvent,
} from "@traycer/protocol/persistence/epic/chat-events";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";
import { tokenUsageSchema } from "@traycer/protocol/persistence/epic/foundation";
import type { UserMessageSender } from "@traycer/protocol/persistence/epic/senders";
import type { ContentBlock } from "@traycer/protocol/persistence/epic/content-blocks";
import { extractPlainTextFromComposerJSONContent } from "@traycer/protocol/common/composer-plain-text";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import {
  buildRowSkeleton,
  transcriptFoldUnitSkeleton,
  transcriptRowBodies,
  type TranscriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import {
  recordByteLength,
  RecordFingerprintMemo,
  type FingerprintedRecord,
  type RecordFingerprint,
} from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import {
  ROW_SKELETON_PREVIEW_MAX_CHARS,
  rowSkeletonEntrySchema,
  rowSkeletonEntrySchemaV153,
  type RowSkeletonEntry,
} from "@traycer/protocol/persistence/chat-transcript/row-skeleton";

/**
 * `buildRowSkeleton` projects persisted messages/events to one skeleton entry
 * per transcript row. These tests pin the properties the module doc calls
 * out: human-vs-A2A preview rules, usage presence, omitted-not-undefined
 * optional keys, preview collapsing/capping, and ordinal-skipping for
 * non-materializing events.
 */

const previewText: TranscriptPreviewProjection = (content: JsonContent) =>
  content.text ?? "";

function humanUserMessage(fields: {
  messageId: string;
  timestamp: number;
  text: string;
}): Message {
  return messageSchema.parse({
    role: "user",
    messageId: fields.messageId,
    sender: { type: "user", userId: "u-1" },
    message: { kind: "user", content: { type: "text", text: fields.text } },
    timestamp: fields.timestamp,
    sessionAnchor: null,
  });
}

function a2aUserMessage(fields: {
  messageId: string;
  timestamp: number;
}): Message {
  return messageSchema.parse({
    role: "user",
    messageId: fields.messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: "Bot",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    message: {
      kind: "agent",
      content: { type: "text", text: "hi" },
      fromAgentId: "agent-1",
      senderTitle: null,
      senderHarnessId: null,
      reply: { expectsReply: false },
    },
    timestamp: fields.timestamp,
    sessionAnchor: null,
  });
}

function assistantMessage(fields: {
  messageId: string;
  timestamp: number;
  text: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  } | null;
}): Message {
  return messageSchema.parse({
    role: "assistant",
    messageId: fields.messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: null,
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        blockId: `b-${fields.messageId}`,
        status: "completed",
        timestamp: fields.timestamp,
        type: "text",
        text: fields.text,
        providerNotice: null,
      },
    ],
    startedAt: null,
    timestamp: fields.timestamp,
    turnId: null,
    usage: fields.usage === null ? null : tokenUsageSchema.parse(fields.usage),
    reasoningEffort: null,
    serviceTier: null,
    imageResolutions: [],
  });
}

/** An assistant turn whose only block STEERS - one steer row, no slices. */
function steeredTurn(fields: {
  messageId: string;
  timestamp: number;
  steeredMessageId: string;
  sender: UserMessageSender | null;
}): Message {
  const base = assistantMessage({
    messageId: fields.messageId,
    timestamp: fields.timestamp,
    text: "unused",
    usage: null,
  });
  return messageSchema.parse({
    ...base,
    turnId: `t-${fields.messageId}`,
    blocks: [
      {
        blockId: `b-${fields.messageId}`,
        status: "completed",
        timestamp: fields.timestamp,
        type: "steer",
        queueItemId: `q-${fields.messageId}`,
        messageId: fields.steeredMessageId,
        content: { type: "doc" },
        mode: "safe_point",
        sender: fields.sender,
      },
    ],
  });
}

function forkedChatEvent(fields: {
  eventId: string;
  timestamp: number;
}): ChatEvent {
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
    metadata: { sourceChatId: "chat-src", sourceHostId: "host-src" },
  });
}

function nonMaterializingEvent(fields: {
  eventId: string;
  timestamp: number;
}): ChatEvent {
  return chatEventSchema.parse({
    eventId: fields.eventId,
    type: "turn.started",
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

describe("buildRowSkeleton", () => {
  it("produces one entry per row in canonical order, interleaving messages with row-materializing events and dropping non-materializing ones", () => {
    const human = humanUserMessage({
      messageId: "m-human",
      timestamp: 1,
      text: "hi",
    });
    const a2a = a2aUserMessage({ messageId: "m-a2a", timestamp: 2 });
    const dropped = nonMaterializingEvent({ eventId: "e-drop", timestamp: 3 });
    const assistantWithUsage = assistantMessage({
      messageId: "m-assistant",
      timestamp: 4,
      text: "reply",
      usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
    });
    const forked = forkedChatEvent({ eventId: "e-forked", timestamp: 5 });
    const assistantNoUsage = assistantMessage({
      messageId: "m-assistant-2",
      timestamp: 6,
      text: "reply2",
      usage: null,
    });

    const entries = buildRowSkeleton(
      {
        messages: [human, a2a, assistantWithUsage, assistantNoUsage],
        events: [dropped, forked],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );

    expect(entries).toHaveLength(5);
    // Two rules are visible in this order, and the second one surprised the
    // author of this test:
    //
    // 1. Assistant rows are keyed by TURN, not by record. These fixtures carry
    //    `turnId: null`, so the key falls back to `ts:<timestamp>`.
    // 2. Both assistant fixtures also carry `startedAt: null`, so each turn
    //    anchors at the LAST USER TIMESTAMP (2) rather than at its own
    //    timestamp - the legacy fallback. Both turns therefore tie at 2 and
    //    sort ahead of the fork link at 5, even though one of them has
    //    `timestamp: 6`. Ordering assistant rows by the record timestamp would
    //    put the fork link between them; that is precisely the sort-key defect
    //    this projection exists to fix, so the "natural-looking" order here
    //    would be the wrong one.
    expect(entries.map((e) => e.rowId)).toEqual([
      "m-human",
      "m-a2a",
      "assistant:ts:4",
      "assistant:ts:6",
      "forked-chat-link:e-forked",
    ]);
    expect(entries[4]?.role).toBe("system");
  });

  it("seats an imported chat's provenance marker at ordinal 0 as a system row whose body is the event", () => {
    const human = humanUserMessage({
      messageId: "m-human",
      timestamp: 1,
      text: "hi",
    });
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

    const entries = buildRowSkeleton(
      {
        messages: [human],
        events: [imported],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );

    expect(entries.map((e) => e.rowId)).toEqual([
      "imported-chat-marker:e-import",
      "m-human",
    ]);
    expect(entries[0]?.role).toBe("system");
    expect(entries[0]?.preview).toBeUndefined();
    expect(entries[0]?.byteLength).toBeGreaterThan(0);
  });

  it("gives a human user row a preview and no sentByAgent", () => {
    const human = humanUserMessage({
      messageId: "m-1",
      timestamp: 1,
      text: "hello world",
    });

    const [entry] = buildRowSkeleton(
      {
        messages: [human],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );

    if (entry === undefined) throw new Error("expected an entry");
    expect(entry.preview).toBe("hello world");
    expect("sentByAgent" in entry).toBe(false);
  });

  it("gives an A2A user row sentByAgent: true and no preview", () => {
    const a2a = a2aUserMessage({ messageId: "m-1", timestamp: 1 });

    const [entry] = buildRowSkeleton(
      {
        messages: [a2a],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );

    if (entry === undefined) throw new Error("expected an entry");
    expect(entry.sentByAgent).toBe(true);
    expect("preview" in entry).toBe(false);
  });

  it("gives an assistant row usage when the record has one", () => {
    const assistant = assistantMessage({
      messageId: "m-1",
      timestamp: 1,
      text: "reply",
      usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
    });

    const [entry] = buildRowSkeleton(
      {
        messages: [assistant],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );

    if (entry === undefined) throw new Error("expected an entry");
    expect(entry.usage).toEqual({
      inputTokens: 10,
      outputTokens: 20,
      totalTokens: 30,
    });
  });

  it("omits usage from an assistant row whose record has none", () => {
    const assistant = assistantMessage({
      messageId: "m-1",
      timestamp: 1,
      text: "reply",
      usage: null,
    });

    const [entry] = buildRowSkeleton(
      {
        messages: [assistant],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );

    if (entry === undefined) throw new Error("expected an entry");
    expect("usage" in entry).toBe(false);
  });

  it("collapses whitespace runs in the preview without a leading space for leading whitespace", () => {
    const human = humanUserMessage({
      messageId: "m-1",
      timestamp: 1,
      text: "  hello   world  ",
    });

    const [entry] = buildRowSkeleton(
      {
        messages: [human],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );

    if (entry === undefined) throw new Error("expected an entry");
    expect(entry.preview).toBe("hello world");
  });

  it("omits preview entirely for an all-whitespace human message, rather than an empty string", () => {
    const human = humanUserMessage({
      messageId: "m-1",
      timestamp: 1,
      text: "   ",
    });

    const [entry] = buildRowSkeleton(
      {
        messages: [human],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );

    if (entry === undefined) throw new Error("expected an entry");
    expect("preview" in entry).toBe(false);
  });

  it("caps the preview at ROW_SKELETON_PREVIEW_MAX_CHARS", () => {
    const human = humanUserMessage({
      messageId: "m-1",
      timestamp: 1,
      text: "x".repeat(250),
    });

    const [entry] = buildRowSkeleton(
      {
        messages: [human],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );

    if (entry === undefined) throw new Error("expected an entry");
    expect(entry.preview).toHaveLength(ROW_SKELETON_PREVIEW_MAX_CHARS);
    expect(entry.preview).toBe("x".repeat(ROW_SKELETON_PREVIEW_MAX_CHARS));
  });

  it("gives every entry a positive byteLength that grows with record size", () => {
    const small = assistantMessage({
      messageId: "m-1",
      timestamp: 1,
      text: "hi",
      usage: null,
    });
    const large = assistantMessage({
      messageId: "m-2",
      timestamp: 2,
      text: "x".repeat(5000),
      usage: null,
    });

    const [smallEntry, largeEntry] = buildRowSkeleton(
      {
        messages: [small, large],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );

    expect(smallEntry?.byteLength).toBeGreaterThan(0);
    expect(largeEntry?.byteLength).toBeGreaterThan(0);
    expect(largeEntry?.byteLength ?? 0).toBeGreaterThan(
      smallEntry?.byteLength ?? 0,
    );
  });

  it("charges a steer row for the steer block AND the steered record", () => {
    // `rowRecordIds` serves both for this row - the block carries the badge,
    // mode and sender, the record carries the message - so a hint that named
    // only one of them under-reports the row. The list turns that hint into a
    // placeholder height, and an under-reported row reserves too little space,
    // which is a visible jump when the body lands.
    const steered = humanUserMessage({
      messageId: "m-steer",
      timestamp: 5,
      text: "x".repeat(4000),
    });
    const turn = steeredTurn({
      messageId: "m-turn",
      timestamp: 10,
      steeredMessageId: "m-steer",
      sender: null,
    });
    const orphaned = steeredTurn({
      messageId: "m-turn-2",
      timestamp: 20,
      // No such record: the row is the steer block alone.
      steeredMessageId: "m-gone",
      sender: null,
    });

    const withRecord = buildRowSkeleton(
      {
        messages: [steered, turn],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );
    const blockOnly = buildRowSkeleton(
      {
        messages: [orphaned],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );

    const steerRow = withRecord.find((entry) => entry.rowId === "m-steer");
    const orphanRow = blockOnly.find((entry) =>
      entry.rowId.startsWith("steer:"),
    );
    expect(steerRow).toBeDefined();
    expect(orphanRow?.byteLength ?? 0).toBeGreaterThan(0);
    // Against the RECORD, not against the block-only row: "bigger than a small
    // row" is true of `recordByteLength(message)` alone, so it would pass with
    // the block silently dropped. Strictly greater than the record is what
    // only the sum satisfies.
    expect(steerRow?.byteLength ?? 0).toBeGreaterThan(
      recordByteLength(steered),
    );
  });

  it("produces entries that all parse against rowSkeletonEntrySchema", () => {
    const human = humanUserMessage({
      messageId: "m-1",
      timestamp: 1,
      text: "hi",
    });
    const a2a = a2aUserMessage({ messageId: "m-2", timestamp: 2 });
    const assistant = assistantMessage({
      messageId: "m-3",
      timestamp: 3,
      text: "reply",
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
    });
    const forked = forkedChatEvent({ eventId: "e-1", timestamp: 4 });

    const entries = buildRowSkeleton(
      {
        messages: [human, a2a, assistant],
        events: [forked],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );

    for (const entry of entries) {
      expect(() => rowSkeletonEntrySchema.parse(entry)).not.toThrow();
    }
  });

  it("an event that materializes no row occupies no ordinal", () => {
    const before = humanUserMessage({
      messageId: "m-before",
      timestamp: 1,
      text: "before",
    });
    const dropped = nonMaterializingEvent({ eventId: "e-drop", timestamp: 2 });
    const after = humanUserMessage({
      messageId: "m-after",
      timestamp: 3,
      text: "after",
    });

    const entries = buildRowSkeleton(
      {
        messages: [before, after],
        events: [dropped],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );

    expect(entries).toHaveLength(2);
    expect(entries.map((e) => e.rowId)).toEqual(["m-before", "m-after"]);
  });
  /**
   * An orphaned steer's provenance lives on the BLOCK, because the record a
   * checkpoint removed is where every other row reads it from. Getting this
   * wrong is not a cosmetic mislabel: the minimap lists human turns, so an A2A
   * steer shows up there as an "Untitled message" and then re-classifies and
   * vanishes the moment the row hydrates - the list changing under the reader
   * for a row they never touched.
   */
  it("classifies an ORPHANED steer from its block's sender", () => {
    const agentOrphan = steeredTurn({
      messageId: "m-a2a",
      timestamp: 10,
      steeredMessageId: "m-gone",
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: "agent-7",
        displayName: "Bot",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
    });
    const humanOrphan = steeredTurn({
      messageId: "m-human",
      timestamp: 20,
      steeredMessageId: "m-also-gone",
      sender: { type: "user", userId: "owner-1" },
    });
    const legacyOrphan = steeredTurn({
      messageId: "m-legacy",
      timestamp: 30,
      // Persisted before the block carried a sender at all. The renderer reads
      // that as a "you" row, so the skeleton must agree rather than guess.
      steeredMessageId: "m-long-gone",
      sender: null,
    });

    const entries = buildRowSkeleton(
      {
        messages: [agentOrphan, humanOrphan, legacyOrphan],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );

    const steerRows = entries.filter((entry) =>
      entry.rowId.startsWith("steer:"),
    );
    expect(steerRows).toHaveLength(3);
    expect(steerRows.map((entry) => entry.sentByAgent ?? false)).toEqual([
      true,
      false,
      false,
    ]);
  });
});

describe("a person's reaction to one of the bot's sends", () => {
  const REACTION = personReactionContent({
    onMessageId: "assistant-1",
    onBlockId: "block-1",
    emoji: "\u{1F44D}",
  });
  const realPreview: TranscriptPreviewProjection =
    extractPlainTextFromComposerJSONContent;

  function userRow(messageId: string, content: JsonContent): Message {
    return messageSchema.parse({
      role: "user",
      messageId,
      sender: { type: "user", userId: "u-1" },
      message: { kind: "user", content },
      timestamp: 1,
      sessionAnchor: null,
    });
  }

  function skeletonOf(messages: Message[]): readonly RowSkeletonEntry[] {
    return buildRowSkeleton(
      { messages, events: [], activeTurnId: null, chatId: "chat-1" },
      realPreview,
      null,
    );
  }

  it("flags a user row whose content is one reaction, and keeps the emoji as its preview", () => {
    const [entry] = skeletonOf([userRow("m-react", REACTION)]);

    if (entry === undefined) throw new Error("expected an entry");
    expect(entry.personReaction).toBe(true);
    expect(entry.preview).toBe("\u{1F44D}");
    expect(rowSkeletonEntrySchemaV153.parse(entry)).toEqual(entry);
  });

  it("is stripped of the flag by the frozen entry schema every line below 1.53 binds", () => {
    const [entry] = skeletonOf([userRow("m-react", REACTION)]);

    if (entry === undefined) throw new Error("expected an entry");
    const frozen = rowSkeletonEntrySchema.parse(entry);
    expect(Object.hasOwn(frozen, "personReaction")).toBe(false);
    expect(frozen).toEqual({ ...entry, personReaction: undefined });
  });

  it("flags a clear, which has no emoji to preview", () => {
    const [entry] = skeletonOf([
      userRow(
        "m-clear",
        personReactionContent({
          onMessageId: "assistant-1",
          onBlockId: "block-1",
          emoji: null,
        }),
      ),
    ]);

    if (entry === undefined) throw new Error("expected an entry");
    expect(entry.personReaction).toBe(true);
  });

  it("does not flag an ordinary row, and leaves the key out", () => {
    const entries = skeletonOf([
      userRow("m-words", {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "\u{1F44D} thanks" }],
          },
        ],
      }),
      assistantMessage({
        messageId: "m-assistant",
        timestamp: 2,
        text: "ok",
        usage: null,
      }),
    ]);

    expect(entries).toHaveLength(2);
    for (const entry of entries) {
      expect("personReaction" in entry).toBe(false);
    }
  });

  it("does not flag an agent's row whose content is shaped like a reaction", () => {
    const a2a = messageSchema.parse({
      role: "user",
      messageId: "m-a2a",
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: "agent-1",
        displayName: "Bot",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      message: {
        kind: "agent",
        content: REACTION,
        fromAgentId: "agent-1",
        senderTitle: null,
        senderHarnessId: null,
        reply: { expectsReply: false },
      },
      timestamp: 1,
      sessionAnchor: null,
    });

    const [entry] = skeletonOf([a2a]);

    if (entry === undefined) throw new Error("expected an entry");
    expect(entry.sentByAgent).toBe(true);
    expect("personReaction" in entry).toBe(false);
  });

  it("does not flag a row that mixes a reaction with words", () => {
    const [entry] = skeletonOf([
      userRow("m-mixed", {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              ...(REACTION.content?.[0]?.content ?? []),
              { type: "text", text: " nice" },
            ],
          },
        ],
      }),
    ]);

    if (entry === undefined) throw new Error("expected an entry");
    expect("personReaction" in entry).toBe(false);
  });

  it("flags a steer row whose steered user record is a reaction, and not one whose record is words", () => {
    const entries = skeletonOf([
      userRow("m-react", REACTION),
      steeredTurn({
        messageId: "m-turn-1",
        timestamp: 10,
        steeredMessageId: "m-react",
        sender: { type: "user", userId: "u-1" },
      }),
      userRow("m-words", {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "go on" }] },
        ],
      }),
      steeredTurn({
        messageId: "m-turn-2",
        timestamp: 20,
        steeredMessageId: "m-words",
        sender: { type: "user", userId: "u-1" },
      }),
    ]);

    // A steer whose user record survives takes that record's id: one row for
    // it, drawn from the record.
    const byId = (rowId: string) =>
      entries.filter((entry) => entry.rowId === rowId);
    expect(byId("m-react")).toHaveLength(1);
    expect(byId("m-words")).toHaveLength(1);
    expect(byId("m-react")[0]?.personReaction).toBe(true);
    expect(byId("m-react")[0]?.preview).toBe("\u{1F44D}");
    expect("personReaction" in (byId("m-words")[0] ?? {})).toBe(false);
  });
});

/**
 * # The row's projection CONTEXT is part of its invalidation fingerprint
 *
 * `transcriptRowContextSchema`'s values are derived from WHOLE history: a
 * setup card's window is open until a `worktree.missing` closes it, and that
 * boundary event arrives arbitrarily later than the card's own records. The
 * card's records do not move, so every other skeleton field is byte-identical -
 * and the context rides the RANGE, not the skeleton, so there is no entry field
 * of its own to differ either.
 *
 * Absent this the host's comparison reports "unchanged", no `updated` is
 * emitted, and the client renders a historical setup card as the live one for
 * the rest of the connection.
 */
describe("row context in the body fingerprint", () => {
  function setupEvent(fields: {
    eventId: string;
    type: ChatEvent["type"];
    timestamp: number;
  }): ChatEvent {
    return chatEventSchema.parse({
      eventId: fields.eventId,
      type: fields.type,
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
      metadata: { workspacePath: "/repo" },
    });
  }

  const running = setupEvent({
    eventId: "e-running",
    type: "setup.running",
    timestamp: 1,
  });
  const succeeded = setupEvent({
    eventId: "e-succeeded",
    type: "setup.succeeded",
    timestamp: 2,
  });
  // The boundary. Not a setup event, forms no card of its own, and belongs to
  // no card's record set - so it changes the FIRST card's context and nothing
  // else about it.
  const missing = setupEvent({
    eventId: "e-missing",
    type: "worktree.missing",
    timestamp: 3,
  });

  function cardEntryFor(events: ReadonlyArray<ChatEvent>) {
    const entries = buildRowSkeleton(
      {
        messages: [],
        events: [...events],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );
    const card = entries.find((entry) => entry.role === "system");
    expect(card).toBeDefined();
    return card!;
  }

  it("moves the digest when a later event closes an earlier row's window", () => {
    const open = cardEntryFor([running, succeeded]);
    const closed = cardEntryFor([running, succeeded, missing]);

    // Sanity: the fixture really did flip only the context. Without this the
    // assertion below could pass on a fixture that changed the records too.
    expect(open.rowId).toBe(closed.rowId);
    expect(open.createdAt).toBe(closed.createdAt);
    expect(open.role).toBe(closed.role);
    expect(open.byteLength).toBe(closed.byteLength);
    expect(open.preview).toBe(closed.preview);
    expect(open.sentByAgent).toBe(closed.sentByAgent);

    expect(open.bodyDigest).not.toBe(closed.bodyDigest);
  });

  it("leaves the digest alone when the context did not move", () => {
    // The other half: the fingerprint must not report a change for a rebuild
    // that landed on the same answer, or every rebuild would evict every row.
    expect(cardEntryFor([running, succeeded]).bodyDigest).toBe(
      cardEntryFor([running, succeeded]).bodyDigest,
    );
  });
});

/**
 * # An assistant slice's DECORATING events are part of its fingerprint too
 *
 * The finding this closes named two things, and the projection context above is
 * only the first. A range serves a turn's decorating events with every slice of
 * it (`rowRecordIds`), and the renderer folds them into the elapsed counter and
 * the restore affordance - so a `checkpoint.captured` landing on a turn whose
 * rows are already hydrated changes what those rows render while `blockIds`,
 * and therefore every field of the entry, stays identical.
 *
 * The failure is the quietest kind: the row is there, and merely poorer than it
 * was - a restore dialog with no restore point.
 */
describe("decorating events in the body fingerprint", () => {
  const assistant = assistantMessage({
    messageId: "m-assistant",
    timestamp: 10,
    text: "reply",
    usage: null,
  });
  const turnId = "t-1";

  function turnEvent(fields: {
    eventId: string;
    type: ChatEvent["type"];
    timestamp: number;
  }): ChatEvent {
    return chatEventSchema.parse({
      eventId: fields.eventId,
      type: fields.type,
      timestamp: fields.timestamp,
      clientActionId: null,
      actor: null,
      message: null,
      turnId,
      messageId: null,
      queueItemId: null,
      approvalId: null,
      blockId: null,
      severity: "info",
      metadata: null,
    });
  }

  /** The assistant record, re-parsed onto the turn the events decorate. */
  const turnAssistant = messageSchema.parse({ ...assistant, turnId });
  const started = turnEvent({
    eventId: "e-started",
    type: "turn.started",
    timestamp: 9,
  });
  const captured = turnEvent({
    eventId: "e-checkpoint",
    type: "checkpoint.captured",
    timestamp: 11,
  });

  function sliceEntryFor(events: ReadonlyArray<ChatEvent>) {
    const entries = buildRowSkeleton(
      {
        messages: [turnAssistant],
        events: [...events],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );
    const slice = entries.find((entry) => entry.role === "assistant");
    expect(slice).toBeDefined();
    return slice!;
  }

  it("moves the digest when a checkpoint decorates an already-projected turn", () => {
    const before = sliceEntryFor([started]);
    const after = sliceEntryFor([started, captured]);

    // Sanity: the row itself did not move - only what decorates it.
    expect(before.rowId).toBe(after.rowId);
    expect(before.createdAt).toBe(after.createdAt);
    expect(before.byteLength).toBe(after.byteLength);

    expect(before.bodyDigest).not.toBe(after.bodyDigest);
  });

  it("leaves byteLength alone, because the turn's records are shared", () => {
    // Charged per ROW: billing every slice of a steered turn for the whole
    // turn's decorating events would over-estimate its height several times
    // over. The digest has no such additivity to protect - it only has to move.
    expect(sliceEntryFor([started, captured]).byteLength).toBe(
      sliceEntryFor([started]).byteLength,
    );
  });
});

/** True when any UTF-16 unit is a surrogate without its partner. */
function hasUnpairedSurrogate(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    const isHigh = unit >= 0xd800 && unit <= 0xdbff;
    const isLow = unit >= 0xdc00 && unit <= 0xdfff;
    if (!isHigh && !isLow) continue;
    if (isLow) return true; // a low half reached before its high half
    const next = text.charCodeAt(index + 1);
    if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
    index += 1;
  }
  return false;
}

describe("the preview stays well-formed UTF-16", () => {
  /** An emoji is one code point and TWO UTF-16 units. */
  const EMOJI = "\u{1F600}";

  it("never ends on a lone high surrogate at the cap", () => {
    // The loop appends one UNIT per iteration and stops at the cap, so a pair
    // straddling it leaves the high half behind at exactly `maxUnits` - where a
    // length-guarded slice sees nothing to do. The frame's UTF-8 encode then
    // substitutes U+FFFD and the minimap label shows a replacement character.
    const filler = "x".repeat(ROW_SKELETON_PREVIEW_MAX_CHARS - 1);
    const entries = buildRowSkeleton(
      {
        messages: [
          humanUserMessage({
            messageId: "m-1",
            timestamp: 1,
            text: `${filler}${EMOJI}tail`,
          }),
        ],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );

    const preview = entries[0].preview ?? "";
    expect(preview.length).toBeLessThanOrEqual(ROW_SKELETON_PREVIEW_MAX_CHARS);
    // The assertion that matters: no unpaired surrogate anywhere. Written out
    // rather than via `toWellFormed()`, which would be doing the same scan with
    // a runtime that may not have it.
    expect(hasUnpairedSurrogate(preview)).toBe(false);
  });

  it("keeps a pair that fits whole", () => {
    // The bound: trimming must not eat a surrogate pair the cap had room for.
    const entries = buildRowSkeleton(
      {
        messages: [
          humanUserMessage({
            messageId: "m-1",
            timestamp: 1,
            text: `hi ${EMOJI}`,
          }),
        ],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );

    expect(entries[0].preview).toContain(EMOJI);
  });
});

/**
 * # The turn's IMAGE RESOLUTION record is part of the fingerprint too
 *
 * Third member of the family the two blocks above establish: something a row
 * renders that no field of its skeleton entry can see.
 * `image_resolution.updated` rewrites the message-level `imageResolutions`
 * array and touches no content block, so a settled hydrated row whose image has
 * just resolved - or just failed - rebuilds byte-identically. No `updated` is
 * emitted, and the client keeps showing the old consent/error state until it
 * reconnects.
 */
describe("image resolutions in the body fingerprint", () => {
  function sliceEntryWithResolutions(
    imageResolutions: ReadonlyArray<Record<string, unknown>>,
  ) {
    const assistant = messageSchema.parse({
      ...assistantMessage({
        messageId: "m-assistant",
        timestamp: 10,
        text: "see ![alt](https://example.test/i.png)",
        usage: null,
      }),
      imageResolutions: [...imageResolutions],
    });
    const entries = buildRowSkeleton(
      {
        messages: [assistant],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );
    const slice = entries.find((entry) => entry.role === "assistant");
    expect(slice).toBeDefined();
    return slice!;
  }

  const pending = {
    source: "https://example.test/i.png",
    canonicalSource: "https://example.test/i.png",
    width: null,
    height: null,
    state: "consent-required",
    attachmentHash: null,
    mediaType: null,
  };
  const resolved = {
    source: "https://example.test/i.png",
    canonicalSource: "https://example.test/i.png",
    width: 640,
    height: 480,
    state: "resolved",
    attachmentHash: "a".repeat(64),
    mediaType: "image/png",
  };

  it("moves the digest when an image resolves without any block changing", () => {
    const before = sliceEntryWithResolutions([pending]);
    const after = sliceEntryWithResolutions([resolved]);

    // Sanity: nothing else about the row moved. This is the whole finding -
    // every compared field is identical and the row still renders differently.
    expect(before.rowId).toBe(after.rowId);
    expect(before.createdAt).toBe(after.createdAt);
    expect(before.byteLength).toBe(after.byteLength);
    expect(before.preview).toBe(after.preview);

    expect(before.bodyDigest).not.toBe(after.bodyDigest);
  });

  it("leaves byteLength alone, because the record belongs to the turn", () => {
    // Same rule the decorating events follow: shared by every slice, so
    // charging it per row would over-report a steered turn's height.
    expect(sliceEntryWithResolutions([resolved]).byteLength).toBe(
      sliceEntryWithResolutions([pending]).byteLength,
    );
  });
});

/**
 * # A warm `RecordFingerprintMemo` pays for the changed record, not the chat
 *
 * The whole point of `record-bytes.ts`'s `RecordFingerprintMemo`: a record
 * that is the identical OBJECT on the next rebuild answers from the map, and
 * only a record that was never in the map - because it is a new object a
 * copy-on-write fold produced - costs an encoding pass. This is the property
 * that turns a live chat's per-commit rebuild from O(transcript) into
 * O(what changed).
 */
describe("rebuild cost with a warm RecordFingerprintMemo", () => {
  const BLOCKS_PER_ASSISTANT_TURN = 3;
  const TURN_COUNT = 4;

  function assistantTurnMessage(fields: {
    messageId: string;
    timestamp: number;
    turnId: string;
    blockTexts: readonly string[];
    imageResolutions: ReadonlyArray<Record<string, unknown>>;
  }): Message {
    return messageSchema.parse({
      role: "assistant",
      messageId: fields.messageId,
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: "agent-1",
        displayName: null,
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: fields.blockTexts.map((text, blockIndex) => ({
        blockId: `b-${fields.messageId}-${blockIndex}`,
        status: "completed",
        timestamp: fields.timestamp,
        type: "text",
        text,
        providerNotice: null,
      })),
      startedAt: fields.timestamp,
      timestamp: fields.timestamp,
      turnId: fields.turnId,
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      imageResolutions: fields.imageResolutions,
    });
  }

  function blockTextsFor(turnNumber: number, marker: string): string[] {
    return Array.from(
      { length: BLOCKS_PER_ASSISTANT_TURN },
      (_, blockIndex) => `${marker} turn ${turnNumber} block ${blockIndex}`,
    );
  }

  function transcriptTurn(turnNumber: number, marker: string): Message[] {
    return [
      humanUserMessage({
        messageId: `m-user-${turnNumber}`,
        timestamp: turnNumber * 10,
        text: `question ${turnNumber}`,
      }),
      assistantTurnMessage({
        messageId: `m-assistant-${turnNumber}`,
        timestamp: turnNumber * 10 + 1,
        turnId: `t-${turnNumber}`,
        blockTexts: blockTextsFor(turnNumber, marker),
        imageResolutions: [],
      }),
    ];
  }

  it("recomputes only the replaced record's own blocks and imageResolutions, not the transcript", () => {
    const messages = Array.from({ length: TURN_COUNT }, (_, i) =>
      transcriptTurn(i + 1, "original"),
    ).flat();

    const memo = new RecordFingerprintMemo();
    const first = buildRowSkeleton(
      { messages, events: [], activeTurnId: null, chatId: "chat-1" },
      previewText,
      memo,
    );

    // Every OTHER record - every other message, block, and imageResolutions
    // array - stays the identical object it was for `first`. Only this one
    // turn's assistant record is replaced, by a fresh object a copy-on-write
    // fold would have produced for an edited turn.
    const targetTurnNumber = 2;
    const replacedMessageId = `m-assistant-${targetTurnNumber}`;
    const replaced = assistantTurnMessage({
      messageId: replacedMessageId,
      timestamp: targetTurnNumber * 10 + 1,
      turnId: `t-${targetTurnNumber}`,
      blockTexts: blockTextsFor(targetTurnNumber, "edited"),
      imageResolutions: [],
    });
    const rebuiltMessages = messages.map((message) =>
      message.messageId === replacedMessageId ? replaced : message,
    );

    const stringifySpy = vi.spyOn(JSON, "stringify");
    let second: readonly RowSkeletonEntry[];
    let stringifyCallCount: number;
    try {
      second = buildRowSkeleton(
        {
          messages: rebuiltMessages,
          events: [],
          activeTurnId: null,
          chatId: "chat-1",
        },
        previewText,
        memo,
      );
      // Read before `mockRestore`, which clears the recorded call history
      // along with the mocked implementation.
      stringifyCallCount = stringifySpy.mock.calls.length;
    } finally {
      stringifySpy.mockRestore();
    }

    // One `fingerprintRecord` encoding per block the replaced record carries,
    // plus one for its `imageResolutions` array - see `RecordFingerprintMemo`'s
    // doc in `record-bytes.ts`. Nothing else in the transcript is a new object,
    // so the memo answers every other contribution - every other message, every
    // other block, the shared row context - from cache, without a single
    // `JSON.stringify` call.
    expect(stringifyCallCount).toBe(BLOCKS_PER_ASSISTANT_TURN + 1);

    const targetRowIndex = second.findIndex(
      (entry) => entry.rowId === `assistant:t-${targetTurnNumber}`,
    );
    expect(targetRowIndex).toBeGreaterThanOrEqual(0);
    expect(second[targetRowIndex]?.bodyDigest).not.toBe(
      first[targetRowIndex]?.bodyDigest,
    );
    // Everything else is byte-for-byte the same skeleton it was before -
    // the memo decides what is RECOMPUTED, never what is computed.
    second.forEach((entry, index) => {
      if (index === targetRowIndex) return;
      expect(entry).toEqual(first[index]);
    });
  });
});

/**
 * # A shared record moves every row that folds it, not just one
 *
 * Rows and records are many-to-many (`row-skeleton.ts`, "No record
 * identity"): a steer block splits one assistant turn into several rows, and
 * every one of them shares the turn's `messageIds` - so an
 * `image_resolution.updated` on that record has to invalidate every slice it
 * decorates, not only the one that happens to hold the changed block. Getting
 * this wrong the other way - keying the memo on a ROW instead of a record -
 * is exactly what the class's own doc calls out as the failure this shape
 * exists to catch.
 */
describe("a record shared by several rows moves all of them", () => {
  function steerSplitTurn(fields: {
    messageId: string;
    timestamp: number;
    turnId: string;
    steeredMessageId: string;
    imageResolutions: ReadonlyArray<Record<string, unknown>>;
  }): Message {
    return messageSchema.parse({
      role: "assistant",
      messageId: fields.messageId,
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: "agent-1",
        displayName: null,
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [
        {
          blockId: `b-${fields.messageId}-0`,
          status: "completed",
          timestamp: fields.timestamp,
          type: "text",
          text: "before the steer",
          providerNotice: null,
        },
        {
          blockId: `b-${fields.messageId}-steer`,
          status: "completed",
          timestamp: fields.timestamp,
          type: "steer",
          queueItemId: `q-${fields.messageId}`,
          messageId: fields.steeredMessageId,
          content: { type: "doc" },
          mode: "safe_point",
          sender: null,
        },
        {
          blockId: `b-${fields.messageId}-1`,
          status: "completed",
          timestamp: fields.timestamp,
          type: "text",
          text: "after the steer",
          providerNotice: null,
        },
      ],
      startedAt: fields.timestamp,
      timestamp: fields.timestamp,
      turnId: fields.turnId,
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      imageResolutions: fields.imageResolutions,
    });
  }

  it("moves BOTH slices of a steer-split turn when the shared record's imageResolutions changes", () => {
    const steered = humanUserMessage({
      messageId: "m-steer",
      timestamp: 5,
      text: "steer content",
    });
    const before = steerSplitTurn({
      messageId: "m-turn",
      timestamp: 10,
      turnId: "t-1",
      steeredMessageId: "m-steer",
      imageResolutions: [],
    });

    const memo = new RecordFingerprintMemo();
    const firstEntries = buildRowSkeleton(
      {
        messages: [steered, before],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      memo,
    );
    const beforeSlices = firstEntries.filter((entry) =>
      entry.rowId.startsWith("assistant:t-1:part:"),
    );
    // Sanity: the steer really did split the turn into two slices sharing one
    // record, which is the shape this test needs.
    expect(beforeSlices).toHaveLength(2);

    // The SAME record - identical messageId, turnId and blocks - except its
    // `imageResolutions` resolved. `absorbImageResolutions` reads this off
    // `source.messageIds`, which every slice of a turn shares, so this is the
    // one change that should reach both parts without touching either slice's
    // own `blockIds`.
    const after = steerSplitTurn({
      messageId: "m-turn",
      timestamp: 10,
      turnId: "t-1",
      steeredMessageId: "m-steer",
      imageResolutions: [
        {
          source: "https://example.test/i.png",
          canonicalSource: "https://example.test/i.png",
          width: 640,
          height: 480,
          state: "resolved",
          attachmentHash: "a".repeat(64),
          mediaType: "image/png",
        },
      ],
    });

    const secondEntries = buildRowSkeleton(
      {
        messages: [steered, after],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      memo,
    );
    const afterSlices = secondEntries.filter((entry) =>
      entry.rowId.startsWith("assistant:t-1:part:"),
    );
    expect(afterSlices).toHaveLength(2);

    expect(afterSlices[0]?.bodyDigest).not.toBe(beforeSlices[0]?.bodyDigest);
    expect(afterSlices[1]?.bodyDigest).not.toBe(beforeSlices[1]?.bodyDigest);
  });
});

/**
 * # The combine is order-sensitive
 *
 * `rowBodyFingerprint` folds each contributing record's fingerprint through
 * `pushContentFingerprint`, delimited by `CONTRIBUTION_SEPARATOR` - see
 * `build-skeleton.ts`'s doc on that constant. A combine that concatenated the
 * VARIABLE-width per-record digests without a delimiter would let two
 * different orderings collide whenever their digests happened to concatenate
 * to the same string; this pins that the combine actually depends on order,
 * which is the only thing standing between a reordered turn and a stale
 * `bodyDigest`.
 */
describe("the body digest is order-sensitive", () => {
  function singleRecordTurn(fields: {
    messageId: string;
    turnId: string;
    timestamp: number;
    blocks: readonly ContentBlock[];
  }): Message {
    return messageSchema.parse({
      role: "assistant",
      messageId: fields.messageId,
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: "agent-1",
        displayName: null,
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: fields.blocks,
      startedAt: fields.timestamp,
      timestamp: fields.timestamp,
      turnId: fields.turnId,
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      imageResolutions: [],
    });
  }

  it("fingerprints the same two blocks differently depending on their order", () => {
    const blockA: ContentBlock = {
      blockId: "b-a",
      status: "completed",
      timestamp: 1,
      type: "text",
      text: "hello",
      providerNotice: null,
    };
    const blockB: ContentBlock = {
      blockId: "b-b",
      status: "completed",
      timestamp: 1,
      type: "text",
      text: "world",
      providerNotice: null,
    };

    const forward = singleRecordTurn({
      messageId: "m-1",
      turnId: "t-1",
      timestamp: 1,
      blocks: [blockA, blockB],
    });
    const backward = singleRecordTurn({
      messageId: "m-1",
      turnId: "t-1",
      timestamp: 1,
      blocks: [blockB, blockA],
    });

    const [forwardEntry] = buildRowSkeleton(
      { messages: [forward], events: [], activeTurnId: null, chatId: "chat-1" },
      previewText,
      null,
    );
    const [backwardEntry] = buildRowSkeleton(
      {
        messages: [backward],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      null,
    );

    // Sanity: same row, same set of bytes underneath - only the order they
    // were absorbed in differs.
    expect(forwardEntry?.rowId).toBe(backwardEntry?.rowId);
    expect(forwardEntry?.byteLength).toBe(backwardEntry?.byteLength);

    expect(forwardEntry?.bodyDigest).not.toBe(backwardEntry?.bodyDigest);
  });

  /**
   * The pair that makes the SEPARATOR load-bearing, rather than the ordering.
   *
   * The test above passes with or without `CONTRIBUTION_SEPARATOR`, because two
   * real digests taken over "hello" and "world" concatenate to different
   * strings in either order and the lanes see different bytes either way. It
   * pins that the combine depends on order; it cannot see WHY the delimiter is
   * there.
   *
   * These two do. `finishContentFingerprint` pads only its low lane, so a
   * digest is 8 to 14 characters, and an 8-character digest followed by a
   * 9-character one is the same seventeen characters as the 9 followed by the
   * 8. The FNV lanes are fed characters and a running length - nothing else -
   * so an undelimited combine over this pair produces one digest for two
   * different rows, and a reordered turn keeps the `bodyDigest` it had. That is
   * the silent failure `bodyDigest` exists to prevent, manufactured by the
   * encoding rather than by the hash.
   *
   * Stubbed through the memo rather than hunted for in real content: the point
   * is the shape of the pair, and a fixture whose real digests happened to
   * collide today would stop testing this the moment either lane's constants
   * moved.
   */
  const COLLIDING_DIGESTS: ReadonlyMap<string, string> = new Map([
    ["b-a", "11111111"],
    ["b-b", "111111111"],
  ]);

  /** Answers the two blocks above with that pair, everything else honestly. */
  class CollidingDigestMemo extends RecordFingerprintMemo {
    override lookup(record: FingerprintedRecord): RecordFingerprint {
      const honest = super.lookup(record);
      const stubbed =
        "blockId" in record && record.blockId !== null
          ? COLLIDING_DIGESTS.get(record.blockId)
          : undefined;
      // The honest `byteLength` is kept: only the digest is under test, and a
      // row whose size hint moved would be a different failure.
      return stubbed === undefined
        ? honest
        : { digest: stubbed, byteLength: honest.byteLength };
    }
  }

  it("separates contributions, so two digests that concatenate alike still order differently", () => {
    const blockA: ContentBlock = {
      blockId: "b-a",
      status: "completed",
      timestamp: 1,
      type: "text",
      text: "hello",
      providerNotice: null,
    };
    const blockB: ContentBlock = {
      blockId: "b-b",
      status: "completed",
      timestamp: 1,
      type: "text",
      text: "world",
      providerNotice: null,
    };

    // Sanity: the pair really is the ambiguous shape - the two orders are
    // indistinguishable once concatenated, so anything that still tells them
    // apart is the delimiter doing it.
    const digestA = COLLIDING_DIGESTS.get("b-a") ?? "";
    const digestB = COLLIDING_DIGESTS.get("b-b") ?? "";
    expect(digestA + digestB).toBe(digestB + digestA);

    const forward = singleRecordTurn({
      messageId: "m-1",
      turnId: "t-1",
      timestamp: 1,
      blocks: [blockA, blockB],
    });
    const backward = singleRecordTurn({
      messageId: "m-1",
      turnId: "t-1",
      timestamp: 1,
      blocks: [blockB, blockA],
    });

    const [forwardEntry] = buildRowSkeleton(
      { messages: [forward], events: [], activeTurnId: null, chatId: "chat-1" },
      previewText,
      new CollidingDigestMemo(),
    );
    const [backwardEntry] = buildRowSkeleton(
      {
        messages: [backward],
        events: [],
        activeTurnId: null,
        chatId: "chat-1",
      },
      previewText,
      new CollidingDigestMemo(),
    );

    expect(forwardEntry?.rowId).toBe(backwardEntry?.rowId);
    expect(forwardEntry?.bodyDigest).not.toBe(backwardEntry?.bodyDigest);
  });
});

/**
 * # A memo decides what is recomputed, never what is computed
 *
 * `buildRowSkeleton`'s own doc states this as the property that lets the
 * publisher pass `null`: an unmemoized build, a cold-memo build and a
 * warm-memo build of the SAME input must be the identical skeleton. If they
 * were not, the live host (which always holds a memo) and the publisher
 * (which never does) would disagree about a chat's digests depending on which
 * one wrote them.
 */
describe("a memo never changes what is computed, only what is recomputed", () => {
  it("produces identical skeletons unmemoized, memo-cold, and memo-warm", () => {
    const human = humanUserMessage({
      messageId: "m-1",
      timestamp: 1,
      text: "hi",
    });
    const a2a = a2aUserMessage({ messageId: "m-2", timestamp: 2 });
    const assistant = assistantMessage({
      messageId: "m-3",
      timestamp: 3,
      text: "reply",
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
    });
    const forked = forkedChatEvent({ eventId: "e-1", timestamp: 4 });
    const steeredSource = humanUserMessage({
      messageId: "m-steer",
      timestamp: 5,
      text: "steer",
    });
    const steerTurn = steeredTurn({
      messageId: "m-turn",
      timestamp: 6,
      steeredMessageId: "m-steer",
      sender: null,
    });

    const input = {
      messages: [human, a2a, assistant, steeredSource, steerTurn],
      events: [forked],
      activeTurnId: null,
      chatId: "chat-1",
    };

    const unmemoized = buildRowSkeleton(input, previewText, null);

    const memo = new RecordFingerprintMemo();
    const memoCold = buildRowSkeleton(input, previewText, memo);
    const memoWarm = buildRowSkeleton(input, previewText, memo);

    expect(memoCold).toEqual(unmemoized);
    expect(memoWarm).toEqual(unmemoized);
  });
});

describe("assistant record fields in the body fingerprint", () => {
  const openQuestion = (allowFreeText: boolean) => ({
    requestId: "req-1",
    questions: [
      { text: "Which?", options: ["a", "b"], allowFreeText, settlement: null },
    ],
  });

  function turnRecord(
    patch: Record<string, unknown>,
    texts: readonly [string, string] | null,
  ): Message {
    const base = assistantMessage({
      messageId: "m-turn",
      timestamp: 10,
      text: "unused",
      usage: null,
    });
    const blocks =
      texts === null
        ? base.role === "assistant"
          ? base.blocks
          : []
        : [
            {
              blockId: "b-0",
              status: "completed",
              timestamp: 10,
              type: "text",
              text: texts[0],
              providerNotice: null,
            },
            {
              blockId: "b-steer",
              status: "completed",
              timestamp: 10,
              type: "steer",
              queueItemId: "q-1",
              messageId: "m-steer",
              content: { type: "doc" },
              mode: "safe_point",
              sender: null,
            },
            {
              blockId: "b-1",
              status: "completed",
              timestamp: 10,
              type: "text",
              text: texts[1],
              providerNotice: null,
            },
          ];
    return messageSchema.parse({ ...base, turnId: "t-1", blocks, ...patch });
  }

  function digestsOf(
    record: Message,
    memo: RecordFingerprintMemo | null,
  ): string[] {
    const input = {
      messages: [
        humanUserMessage({ messageId: "m-steer", timestamp: 5, text: "s" }),
        record,
      ],
      events: [],
      activeTurnId: null,
      chatId: "chat-1",
    };
    return buildRowSkeleton(input, previewText, memo)
      .filter((entry) => entry.rowId.startsWith("assistant:t-1"))
      .map((entry) => entry.bodyDigest);
  }

  const single = (patch: Record<string, unknown>): string[] =>
    digestsOf(turnRecord(patch, null), null);

  const announcement = (link: string) => ({ kind: "policy", link });

  it("moves the digest when a bot row's folded field is rewritten and no block changes", () => {
    const bare = single({});
    const withQuestion = single({ question: openQuestion(true) });
    expect(withQuestion).not.toEqual(bare);
    expect(single({ question: openQuestion(false) })).not.toEqual(withQuestion);
    expect(single({ announcement: announcement("a.md") })).not.toEqual(bare);
    expect(single({ announcement: announcement("b.md") })).not.toEqual(
      single({ announcement: announcement("a.md") }),
    );
  });

  it("leaves the digest alone when only a field the turn's own execution writes changes", () => {
    const bare = single({});
    expect(single({ envCredentialVar: "TOKEN_A" })).toEqual(bare);
    expect(
      single({ turnProfile: { profileId: "p", labelSnapshot: "P" } }),
    ).toEqual(bare);
    expect(single({ timestamp: 999 })).toEqual(bare);
  });

  it("gives a record the same digest whether its folded keys are absent or null", () => {
    expect(single({ question: undefined, announcement: undefined })).toEqual(
      single({}),
    );
  });

  it("computes the same digest with a memo as without one", () => {
    const record = turnRecord(
      { question: openQuestion(true), announcement: announcement("a.md") },
      null,
    );
    const unmemoized = digestsOf(record, null);
    const memo = new RecordFingerprintMemo();
    expect(digestsOf(record, memo)).toEqual(unmemoized);
    expect(digestsOf(record, memo)).toEqual(unmemoized);
    expect(unmemoized).not.toEqual(single({}));
  });

  describe("in a turn a steer splits into two slices", () => {
    const split = (
      patch: Record<string, unknown>,
      texts: readonly [string, string],
    ): string[] =>
      digestsOf(turnRecord(patch, texts), new RecordFingerprintMemo());

    it("moves both slices on a folded-field change, and only the changed slice on a block change", () => {
      const base = split({}, ["before", "after"]);
      expect(base).toHaveLength(2);

      const folded = split({ question: openQuestion(true) }, [
        "before",
        "after",
      ]);
      expect(folded[0]).not.toBe(base[0]);
      expect(folded[1]).not.toBe(base[1]);

      const edited = split({}, ["before", "after edited"]);
      expect(edited[0]).toBe(base[0]);
      expect(edited[1]).not.toBe(base[1]);
    });

    describe("the shared digest suffix in a fold unit", () => {
      function fixture() {
        const messages = [
          humanUserMessage({ messageId: "m-steer", timestamp: 5, text: "s" }),
          turnRecord({ question: openQuestion(true) }, ["before", "after 📝"]),
        ];
        const events = [
          nonMaterializingEvent({ eventId: "one", timestamp: 6 }),
          nonMaterializingEvent({ eventId: "two", timestamp: 7 }),
        ];
        const messageIds = ["m-turn"];
        const decoratingEventIds = ["one", "absent", "two"];
        const rows = projectTranscriptRows({
          messages,
          events,
          activeTurnId: null,
          chatId: "chat-1",
        });
        const unit: TranscriptFoldUnit = {
          unitKey: "t:t-1",
          messages,
          events,
          rows: rows.map((row, entry) => ({
            order: {
              section: 0,
              createdAt: 10,
              pass: 0,
              position: 0,
              entry,
              slot: 0,
              card: 0,
            },
            unitState: null,
            descriptor:
              row.source.kind === "assistant-slice"
                ? {
                    ...row,
                    source: { ...row.source, messageIds, decoratingEventIds },
                  }
                : row,
          })),
        };
        expect(unit.rows.map((row) => row.descriptor.source.kind)).toEqual([
          "assistant-slice",
          "steer",
          "assistant-slice",
        ]);
        return { unit, events, decoratingEventIds, messageIds };
      }

      // The plain computation visits every contribution of every row.
      function check(
        unit: TranscriptFoldUnit,
        memo: RecordFingerprintMemo | null,
      ) {
        const plain = transcriptRowBodies(
          unit.rows.map((row) => row.descriptor),
          unit,
        );
        const actual = transcriptFoldUnitSkeleton(unit, previewText, memo);
        expect(actual).toHaveLength(unit.rows.length);
        for (const { rowId, bodyDigest, byteLength } of actual) {
          expect({ bodyDigest, byteLength }).toEqual(plain.get(rowId));
        }
        return actual;
      }

      it("walks the shared lists once, keeping each slice's blocks and length", () => {
        const { unit, events } = fixture();
        const memo = new RecordFingerprintMemo();
        const lookup = vi.spyOn(memo, "lookup");
        const actual = check(unit, memo);
        for (const event of events) {
          expect(
            lookup.mock.calls.filter(([record]) => record === event),
          ).toHaveLength(1);
        }
        expect(actual[0]?.bodyDigest).not.toBe(actual[2]?.bodyDigest);
        expect(actual[0]?.byteLength).not.toBe(actual[2]?.byteLength);
      });

      it("checks both lists when just one slice names different records", () => {
        const { unit, messageIds, decoratingEventIds } = fixture();
        for (const lists of [
          {
            messageIds: [...messageIds],
            decoratingEventIds: [...decoratingEventIds],
          },
          { messageIds, decoratingEventIds: [...decoratingEventIds].reverse() },
          { messageIds, decoratingEventIds: ["one", "absent"] },
          { messageIds: [], decoratingEventIds },
        ]) {
          const rows = unit.rows.map((row, i) => {
            const { descriptor } = row;
            if (i !== 2 || descriptor.source.kind !== "assistant-slice")
              return row;
            return {
              ...row,
              descriptor: {
                ...descriptor,
                source: { ...descriptor.source, ...lists },
              },
            };
          });
          check({ ...unit, rows }, new RecordFingerprintMemo());
        }
      });

      it("discards the suffix between projections even if the lists are edited in place", () => {
        const { unit, decoratingEventIds, messageIds } = fixture();
        const memo = new RecordFingerprintMemo();
        const original = check(unit, memo);
        decoratingEventIds.reverse();
        const reversed = check(unit, memo);
        expect(reversed[0]?.bodyDigest).not.toBe(original[0]?.bodyDigest);
        decoratingEventIds.pop();
        messageIds.pop();
        check(unit, memo);
      });

      it("picks up an event edited in place on a fresh projection", () => {
        const { unit, events } = fixture();
        const before = check(unit, null);
        // A record memo assumes immutable records. Exercise a fresh computation
        // with the very same event and lists, mutating only the event content.
        Object.assign(events[0]!, { timestamp: 8 });
        const after = check(unit, null);
        expect(after[2]?.bodyDigest).not.toBe(before[2]?.bodyDigest);
      });
    });
  });
});
