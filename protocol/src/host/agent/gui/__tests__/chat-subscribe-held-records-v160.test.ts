import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  chatSubscribeV159,
  chatSubscribeV160,
  chatSubscribeV161,
  chatSubscribeWindowedServerFrameSchema,
  openChatSubscribeWindowedServerFrameSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  CHAT_SUBSCRIBE_REPLY_NEXT_STEPS_MINOR,
  CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR,
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import {
  CHAT_SUBSCRIBE_HELD_RECORDS_MINOR,
  chatSubscribeSupportsHeldRecords,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-held-records";
import {
  TRANSCRIPT_HELD_RECORD_ID_MAX_CHARS,
  TRANSCRIPT_RANGE_HELD_RECORDS_MAX,
  TRANSCRIPT_RECORD_TAG_MAX_CHARS,
  type TranscriptHeldRecord,
  type TranscriptOmittedRecord,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";

const REQUEST = {
  requestId: "range-1",
  epoch: 3,
  fromOrdinal: 12,
  toOrdinal: 12,
  maxBytes: 1_048_576,
};

const HELD: readonly TranscriptHeldRecord[] = [
  { kind: "message", id: "turn-a", tag: "c2VxLTQx" },
  { kind: "event", id: "event-a", tag: "c2VxLTQy" },
];

const OMITTED: readonly TranscriptOmittedRecord[] = [
  { kind: "message", id: "turn-a", tag: "c2VxLTQx", index: 0 },
];

const RECORD_TAGS = {
  messages: { "turn-b": "c2VxLTUw" },
  events: {},
};

function loadRangeFrame(
  request: Record<string, unknown>,
): Record<string, unknown> {
  return {
    kind: "loadRange",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    request,
  };
}

function assistantRecord(messageId: string, turnId: string): unknown {
  return {
    role: "assistant",
    messageId,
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
        blockId: `${messageId}-text`,
        status: "completed",
        timestamp: 2,
        text: "settled",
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

/** An answer that serves `turn-b` whole and leaves out `turn-a`. */
function rangeFrame(
  heldFields: Record<string, unknown>,
): Record<string, unknown> {
  return {
    kind: "range",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    range: {
      requestId: "range-1",
      epoch: 3,
      fromOrdinal: 12,
      rowIds: ["row-12", "row-13"],
      messages: [assistantRecord("turn-b", "turn-b")],
      events: [],
      rowContext: {},
      reachedStart: false,
      reachedEnd: false,
      ...heldFields,
    },
  };
}

describe("chat.subscribe@1.60 held records", () => {
  const line = hostStreamRpcRegistry["chat.subscribe"][1];

  it("is the line after next steps, below the head", () => {
    expect(CHAT_SUBSCRIBE_HELD_RECORDS_MINOR).toBe(
      CHAT_SUBSCRIBE_REPLY_NEXT_STEPS_MINOR + 1,
    );
    expect(line.latestMinor).toBeGreaterThan(CHAT_SUBSCRIBE_HELD_RECORDS_MINOR);
    expect(line.versions[59].contract).toBe(chatSubscribeV159);
    expect(line.versions[60].contract).toBe(chatSubscribeV160);
    expect(chatSubscribeV160.schemaVersion).toEqual({ major: 1, minor: 60 });
  });

  // Projection passes a skill change block to every peer at or above its
  // registered minor.
  it("registers the skill change stamp immediately after held records", () => {
    expect(CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR).toBe(
      CHAT_SUBSCRIBE_HELD_RECORDS_MINOR + 1,
    );
    expect(line.latestMinor).toBeGreaterThanOrEqual(
      CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR,
    );
    expect(line.versions[CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR].contract).toBe(
      chatSubscribeV161,
    );
  });

  it("lets a client declare held records only on 1.60 or later", () => {
    expect(chatSubscribeSupportsHeldRecords(null)).toBe(false);
    expect(chatSubscribeSupportsHeldRecords({ major: 1, minor: 59 })).toBe(
      false,
    );
    expect(chatSubscribeSupportsHeldRecords({ major: 1, minor: 60 })).toBe(
      true,
    );
    expect(chatSubscribeSupportsHeldRecords({ major: 2, minor: 0 })).toBe(
      false,
    );
  });

  it("carries a declared list on a 1.60 loadRange", () => {
    const parsed = chatSubscribeV160.clientFrameSchema.parse(
      loadRangeFrame({ ...REQUEST, held: HELD }),
    );
    expect(parsed).toMatchObject({
      kind: "loadRange",
      request: { ...REQUEST, held: HELD },
    });
  });

  it("accepts a request without a list", () => {
    const parsed = chatSubscribeV160.clientFrameSchema.parse(
      loadRangeFrame(REQUEST),
    );
    expect(parsed).toMatchObject({ kind: "loadRange", request: REQUEST });
    expect(parsed).not.toHaveProperty("request.held");
  });

  it("keeps the list off the 1.59 wire", () => {
    const parsed = chatSubscribeV159.clientFrameSchema.parse(
      loadRangeFrame({ ...REQUEST, held: HELD }),
    );
    expect(parsed).toMatchObject({ kind: "loadRange", request: REQUEST });
    expect(parsed).not.toHaveProperty("request.held");
  });

  it("accepts a declared list and an omission list at the bound", () => {
    const atBound = Array.from(
      { length: TRANSCRIPT_RANGE_HELD_RECORDS_MAX },
      (_, index) => ({
        kind: "message" as const,
        id: `turn-${index}`,
        tag: "t".repeat(TRANSCRIPT_RECORD_TAG_MAX_CHARS),
      }),
    );
    expect(
      chatSubscribeV160.clientFrameSchema.safeParse(
        loadRangeFrame({ ...REQUEST, held: atBound }),
      ).success,
    ).toBe(true);
    expect(
      chatSubscribeV160.serverFrameSchema.safeParse(
        rangeFrame({
          omitted: atBound.map((record, index) => ({ ...record, index })),
        }),
      ).success,
    ).toBe(true);
  });

  it.each([
    {
      label: `more than ${TRANSCRIPT_RANGE_HELD_RECORDS_MAX} records`,
      held: Array.from(
        { length: TRANSCRIPT_RANGE_HELD_RECORDS_MAX + 1 },
        (_, index) => ({ kind: "message", id: `turn-${index}`, tag: "t" }),
      ),
    },
    {
      label: "a tag outside the byte-safe alphabet",
      held: [{ kind: "message", id: "turn-a", tag: "seq/41" }],
    },
    {
      label: "a tag over the length bound",
      held: [
        {
          kind: "message",
          id: "turn-a",
          tag: "t".repeat(TRANSCRIPT_RECORD_TAG_MAX_CHARS + 1),
        },
      ],
    },
    {
      label: "an id over the length bound",
      held: [
        {
          kind: "message",
          id: "m".repeat(TRANSCRIPT_HELD_RECORD_ID_MAX_CHARS + 1),
          tag: "t",
        },
      ],
    },
    {
      label: "a record kind other than message or event",
      held: [{ kind: "row", id: "row-12", tag: "t" }],
    },
  ])("refuses a declared list with $label", ({ held }) => {
    expect(
      chatSubscribeV160.clientFrameSchema.safeParse(
        loadRangeFrame({ ...REQUEST, held }),
      ).success,
    ).toBe(false);
  });

  it("carries record tags and omissions on a 1.60 range answer", () => {
    const frame = rangeFrame({ recordTags: RECORD_TAGS, omitted: OMITTED });
    for (const schema of [
      chatSubscribeV160.serverFrameSchema,
      openChatSubscribeWindowedServerFrameSchema,
    ]) {
      expect(schema.parse(frame)).toMatchObject({
        kind: "range",
        range: { recordTags: RECORD_TAGS, omitted: OMITTED },
      });
    }
  });

  it("parses a 1.60 range answer without tags or omissions", () => {
    const parsed = chatSubscribeV160.serverFrameSchema.parse(rangeFrame({}));
    expect(parsed).not.toHaveProperty("range.recordTags");
    expect(parsed).not.toHaveProperty("range.omitted");
  });

  it("lets the host type tags and omissions on the closed live frame", () => {
    expect(
      chatSubscribeWindowedServerFrameSchema.parse(
        rangeFrame({ recordTags: RECORD_TAGS, omitted: OMITTED }),
      ),
    ).toMatchObject({
      kind: "range",
      range: { recordTags: RECORD_TAGS, omitted: OMITTED },
    });
  });

  it("projects tags and omissions away for a 1.59 peer, and keeps them on 1.60", () => {
    const frame = chatSubscribeWindowedServerFrameSchema.parse(
      rangeFrame({ recordTags: RECORD_TAGS, omitted: OMITTED }),
    );
    const older = projectChatServerFrameForVersion(
      frame,
      chatSubscribeV159.schemaVersion,
    );
    expect(older).not.toHaveProperty("range.recordTags");
    expect(older).not.toHaveProperty("range.omitted");
    expect(chatSubscribeV159.serverFrameSchema.parse(older)).toMatchObject({
      kind: "range",
      range: { rowIds: ["row-12", "row-13"] },
    });
    expect(
      projectChatServerFrameForVersion(frame, chatSubscribeV160.schemaVersion),
    ).toMatchObject({
      range: { recordTags: RECORD_TAGS, omitted: OMITTED },
    });
  });

  it("keeps tags and omissions off the 1.59 wire", () => {
    const parsed = chatSubscribeV159.serverFrameSchema.parse(
      rangeFrame({ recordTags: RECORD_TAGS, omitted: OMITTED }),
    );
    expect(parsed).toMatchObject({
      kind: "range",
      range: { rowIds: ["row-12", "row-13"] },
    });
    expect(parsed).not.toHaveProperty("range.recordTags");
    expect(parsed).not.toHaveProperty("range.omitted");
  });

  it.each([
    {
      label: "a negative position",
      omitted: [{ ...OMITTED[0], index: -1 }],
    },
    {
      label: `more than ${TRANSCRIPT_RANGE_HELD_RECORDS_MAX} records`,
      omitted: Array.from(
        { length: TRANSCRIPT_RANGE_HELD_RECORDS_MAX + 1 },
        (_, index) => ({ ...OMITTED[0], id: `turn-${index}`, index }),
      ),
    },
  ])("refuses an omission list with $label", ({ omitted }) => {
    expect(
      chatSubscribeV160.serverFrameSchema.safeParse(rangeFrame({ omitted }))
        .success,
    ).toBe(false);
  });
});

const NEXT_STEPS = ["Go ahead", "Hold off"];

/** A reply row whose tool block carries next steps. */
function replyWithNextSteps(): unknown {
  return {
    role: "assistant",
    messageId: "reply-a",
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: "Bot",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "tool_call",
        blockId: "reply-1",
        status: "completed",
        timestamp: 5,
        toolName: "traycer_reply",
        inputSummary: null,
        inputDetail: null,
        taskTodoItems: null,
        error: null,
        agentMessageSend: {
          receiverAgentId: "person",
          message: "Ready when you are.",
          responseId: null,
          expectReply: false,
        },
        agentMessageReceipt: null,
        managedCommand: null,
        sandbox: null,
        progress: null,
        backgroundOutput: null,
        startedAt: 4,
        endedAt: 5,
        backgroundTask: false,
        stopped: false,
        imageResults: [],
        artifact: null,
        mcpApp: null,
        nextSteps: NEXT_STEPS,
      },
    ],
    startedAt: 1,
    timestamp: 6,
    turnId: "turn-r",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

/** The host's range answer: a reply with next steps, and `heldFields`. */
function replyRange(
  heldFields: Record<string, unknown>,
): ProjectedChatSubscribeServerFrame {
  return {
    kind: "range",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    range: {
      requestId: "range-1",
      epoch: 3,
      fromOrdinal: 12,
      rowIds: ["row-12", "row-13"],
      messages: [replyWithNextSteps()],
      events: [],
      rowContext: {},
      reachedStart: false,
      reachedEnd: false,
      ...heldFields,
    },
  };
}

function nextStepsOfRow(parsed: unknown): unknown {
  const range: unknown =
    typeof parsed === "object" && parsed !== null
      ? Reflect.get(parsed, "range")
      : undefined;
  const messages: unknown =
    typeof range === "object" && range !== null
      ? Reflect.get(range, "messages")
      : undefined;
  const row: unknown = Array.isArray(messages) ? messages[0] : undefined;
  const blocks: unknown =
    typeof row === "object" && row !== null
      ? Reflect.get(row, "blocks")
      : undefined;
  const block: unknown = Array.isArray(blocks) ? blocks[0] : undefined;
  return typeof block === "object" && block !== null
    ? Reflect.get(block, "nextSteps")
    : undefined;
}

describe("chat.subscribe held records beside next steps", () => {
  const line = hostStreamRpcRegistry["chat.subscribe"][1];

  it("client 1.60 with host 1.60: held records on, next steps on", () => {
    expect(
      chatSubscribeSupportsHeldRecords(chatSubscribeV160.schemaVersion),
    ).toBe(true);
    const parsed = chatSubscribeV160.serverFrameSchema.parse(
      projectChatServerFrameForVersion(
        replyRange({ recordTags: RECORD_TAGS, omitted: OMITTED }),
        chatSubscribeV160.schemaVersion,
      ),
    );
    expect(parsed).toMatchObject({
      range: { recordTags: RECORD_TAGS, omitted: OMITTED },
    });
    expect(nextStepsOfRow(parsed)).toEqual(NEXT_STEPS);
  });

  it("client 1.60 with host 1.59: no held list sent, a tagless answer accepted, next steps on", () => {
    expect(
      chatSubscribeSupportsHeldRecords(chatSubscribeV159.schemaVersion),
    ).toBe(false);
    const fromHost = projectChatServerFrameForVersion(
      replyRange({}),
      chatSubscribeV159.schemaVersion,
    );
    for (const schema of [
      chatSubscribeV159.serverFrameSchema,
      openChatSubscribeWindowedServerFrameSchema,
    ]) {
      const parsed = schema.parse(fromHost);
      expect(parsed).not.toHaveProperty("range.recordTags");
      expect(parsed).not.toHaveProperty("range.omitted");
      expect(nextStepsOfRow(parsed)).toEqual(NEXT_STEPS);
    }
  });

  it("client 1.59 and lower with host 1.60: the answer is byte-identical to a 1.59 host's", () => {
    const below = Object.keys(line.versions)
      .map(Number)
      .filter((minor) => minor < CHAT_SUBSCRIBE_HELD_RECORDS_MINOR);
    expect(below).toContain(CHAT_SUBSCRIBE_REPLY_NEXT_STEPS_MINOR);
    for (const minor of below) {
      const negotiated = { major: 1, minor };
      expect(
        JSON.stringify(
          projectChatServerFrameForVersion(
            replyRange({ recordTags: RECORD_TAGS }),
            negotiated,
          ),
        ),
      ).toBe(
        JSON.stringify(
          projectChatServerFrameForVersion(replyRange({}), negotiated),
        ),
      );
    }
    expect(
      nextStepsOfRow(
        projectChatServerFrameForVersion(
          replyRange({ recordTags: RECORD_TAGS }),
          chatSubscribeV159.schemaVersion,
        ),
      ),
    ).toEqual(NEXT_STEPS);
  });
});
