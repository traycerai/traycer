import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  chatSubscribeV158,
  chatSubscribeV159,
  chatSubscribeWindowedServerFrameSchema,
  openChatSubscribeWindowedServerFrameSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  CHAT_SUBSCRIBE_CONNECTOR_PROPOSAL_MINOR,
  projectChatServerFrameForVersion,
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

describe("chat.subscribe@1.59 held records", () => {
  const line = hostStreamRpcRegistry["chat.subscribe"][1];

  it("is the line after connector proposals and the latest one", () => {
    expect(CHAT_SUBSCRIBE_HELD_RECORDS_MINOR).toBe(
      CHAT_SUBSCRIBE_CONNECTOR_PROPOSAL_MINOR + 1,
    );
    expect(line.latestMinor).toBe(CHAT_SUBSCRIBE_HELD_RECORDS_MINOR);
    expect(line.versions[59].contract).toBe(chatSubscribeV159);
    expect(chatSubscribeV159.schemaVersion).toEqual({ major: 1, minor: 59 });
  });

  it("lets a client declare held records only on 1.59 or later", () => {
    expect(chatSubscribeSupportsHeldRecords(null)).toBe(false);
    expect(chatSubscribeSupportsHeldRecords({ major: 1, minor: 58 })).toBe(
      false,
    );
    expect(chatSubscribeSupportsHeldRecords({ major: 1, minor: 59 })).toBe(
      true,
    );
    expect(chatSubscribeSupportsHeldRecords({ major: 2, minor: 0 })).toBe(
      false,
    );
  });

  it("carries a declared list on a 1.59 loadRange", () => {
    const parsed = chatSubscribeV159.clientFrameSchema.parse(
      loadRangeFrame({ ...REQUEST, held: HELD }),
    );
    expect(parsed).toMatchObject({
      kind: "loadRange",
      request: { ...REQUEST, held: HELD },
    });
  });

  it("accepts a request without a list", () => {
    const parsed = chatSubscribeV159.clientFrameSchema.parse(
      loadRangeFrame(REQUEST),
    );
    expect(parsed).toMatchObject({ kind: "loadRange", request: REQUEST });
    expect(parsed).not.toHaveProperty("request.held");
  });

  it("keeps the list off the 1.58 wire", () => {
    const parsed = chatSubscribeV158.clientFrameSchema.parse(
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
      chatSubscribeV159.clientFrameSchema.safeParse(
        loadRangeFrame({ ...REQUEST, held: atBound }),
      ).success,
    ).toBe(true);
    expect(
      chatSubscribeV159.serverFrameSchema.safeParse(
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
      chatSubscribeV159.clientFrameSchema.safeParse(
        loadRangeFrame({ ...REQUEST, held }),
      ).success,
    ).toBe(false);
  });

  it("carries record tags and omissions on a 1.59 range answer", () => {
    const frame = rangeFrame({ recordTags: RECORD_TAGS, omitted: OMITTED });
    for (const schema of [
      chatSubscribeV159.serverFrameSchema,
      openChatSubscribeWindowedServerFrameSchema,
    ]) {
      expect(schema.parse(frame)).toMatchObject({
        kind: "range",
        range: { recordTags: RECORD_TAGS, omitted: OMITTED },
      });
    }
  });

  it("parses a 1.59 range answer without tags or omissions", () => {
    const parsed = chatSubscribeV159.serverFrameSchema.parse(rangeFrame({}));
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

  it("projects tags and omissions away for a 1.58 peer, and keeps them on 1.59", () => {
    const frame = chatSubscribeWindowedServerFrameSchema.parse(
      rangeFrame({ recordTags: RECORD_TAGS, omitted: OMITTED }),
    );
    const older = projectChatServerFrameForVersion(
      frame,
      chatSubscribeV158.schemaVersion,
    );
    expect(older).not.toHaveProperty("range.recordTags");
    expect(older).not.toHaveProperty("range.omitted");
    expect(chatSubscribeV158.serverFrameSchema.parse(older)).toMatchObject({
      kind: "range",
      range: { rowIds: ["row-12", "row-13"] },
    });
    expect(
      projectChatServerFrameForVersion(frame, chatSubscribeV159.schemaVersion),
    ).toMatchObject({
      range: { recordTags: RECORD_TAGS, omitted: OMITTED },
    });
  });

  it("keeps tags and omissions off the 1.58 wire", () => {
    const parsed = chatSubscribeV158.serverFrameSchema.parse(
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
      chatSubscribeV159.serverFrameSchema.safeParse(rangeFrame({ omitted }))
        .success,
    ).toBe(false);
  });
});
