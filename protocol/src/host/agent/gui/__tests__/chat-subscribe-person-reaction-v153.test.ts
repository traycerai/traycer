import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  chatSubscribeV152,
  chatSubscribeV153,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { ToolCallPersonReaction } from "@traycer/protocol/persistence/epic/content-blocks";

/**
 * `chat.subscribe@1.53`: `personReaction` on a `traycer_react` call's
 * `tool_call` block and on its `tool_call.completed` event - the bot's
 * reaction to one of the person's messages. 1.52 and older bind frozen copies
 * without the key, so a frame carrying it parses there with the key gone; a
 * frame without it reads on 1.53 with no reaction and no error. The open
 * request and the client frames are 1.52's: the person's own reaction is an
 * ordinary send.
 */

const line = hostStreamRpcRegistry["chat.subscribe"][1];

const REACTION: ToolCallPersonReaction = {
  messageId: "person-msg-1",
  emoji: "\u{1F44D}",
};

const recordSchema = z.record(z.string(), z.unknown());
const arraySchema = z.array(z.unknown());

function asRecord(value: unknown): Record<string, unknown> {
  return recordSchema.parse(value);
}

function toolCall(withReaction: boolean): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId: "block-1",
    status: "completed",
    timestamp: 5,
    toolName: "traycer_react",
    error: null,
    ...(withReaction ? { personReaction: REACTION } : {}),
  };
}

function assistantRow(withReaction: boolean): Record<string, unknown> {
  return {
    role: "assistant",
    messageId: "assistant-1",
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: "Coder",
    },
    blocks: [toolCall(withReaction)],
    startedAt: 1,
    timestamp: 6,
    turnId: "turn-1",
    usage: null,
  };
}

function snapshotFrame(withReaction: boolean): Record<string, unknown> {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    snapshot: {
      chat: {
        parentId: null,
        id: "chat-1",
        userId: "user-1",
        hostId: "host-1",
        title: "Chat",
        createdAt: 1000,
        updatedAt: 1000,
        isTitleEditedByUser: false,
      },
      access: { role: "owner", ownerUserId: "user-1", canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      transcriptEpoch: 0,
      rowCount: 1,
      indexRevision: null,
      tail: {
        fromOrdinal: 0,
        messages: [assistantRow(withReaction)],
        events: [],
      },
      derived: {
        latestAssistantUsage: null,
        pinnedTodo: null,
        pinnedTaskTodoItems: [],
        latestForkableAssistantMessageId: null,
        restorableSetupInterruption: null,
        interviewAnswerability: [],
        latestAssistantAuthFailureTurnKey: null,
        setupCardWindows: [],
      },
    },
  };
}

function rangeFrame(withReaction: boolean): Record<string, unknown> {
  return {
    kind: "range",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    range: {
      requestId: "range-1",
      epoch: 0,
      fromOrdinal: 0,
      rowIds: ["assistant-1"],
      messages: [assistantRow(withReaction)],
      events: [],
      rowContext: {},
      reachedStart: true,
      reachedEnd: true,
    },
  };
}

function blockDeltaFrame(withReaction: boolean): Record<string, unknown> {
  return {
    kind: "blockDelta",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    event: {
      type: "tool_call.completed",
      blockId: "block-1",
      timestamp: 5,
      toolName: "traycer_react",
      ...(withReaction ? { personReaction: REACTION } : {}),
    },
  };
}

/** `frame` with the reaction's emoji replaced by `emoji`. */
function withEmoji(
  frame: Record<string, unknown>,
  emoji: string,
): Record<string, unknown> {
  return asRecord(
    JSON.parse(
      JSON.stringify(frame).replace(
        JSON.stringify(REACTION.emoji),
        JSON.stringify(emoji),
      ),
    ),
  );
}

type Carrier = readonly [
  name: string,
  frameOf: (withReaction: boolean) => Record<string, unknown>,
  /** The tool block or event that holds the key, out of a parsed frame. */
  holderOf: (parsed: unknown) => Record<string, unknown>,
];

function firstToolBlock(container: unknown): Record<string, unknown> {
  const messages = arraySchema.parse(asRecord(container).messages);
  return asRecord(arraySchema.parse(asRecord(messages[0]).blocks)[0]);
}

const CARRIERS: readonly Carrier[] = [
  [
    "a blockDelta tool_call.completed",
    blockDeltaFrame,
    (parsed) => asRecord(asRecord(parsed).event),
  ],
  [
    "a snapshot tail row",
    snapshotFrame,
    (parsed) => firstToolBlock(asRecord(asRecord(parsed).snapshot).tail),
  ],
  [
    "a range row",
    rangeFrame,
    (parsed) => firstToolBlock(asRecord(parsed).range),
  ],
];

describe("chat.subscribe@1.53 registration", () => {
  it("has its own contract and 1.52's open request and client frames", () => {
    expect(line.latestMinor).toBeGreaterThanOrEqual(53);
    expect(line.versions[53].contract).toBe(chatSubscribeV153);
    expect(chatSubscribeV153.schemaVersion).toEqual({ major: 1, minor: 53 });
    expect(chatSubscribeV153.openRequestSchema).toBe(
      chatSubscribeV152.openRequestSchema,
    );
    expect(chatSubscribeV153.clientFrameSchema).toBe(
      chatSubscribeV152.clientFrameSchema,
    );
    expect(chatSubscribeV153.serverFrameSchema).not.toBe(
      chatSubscribeV152.serverFrameSchema,
    );
  });
});

describe.each(CARRIERS)("the reaction on %s", (_name, frameOf, holderOf) => {
  it("reaches a 1.53 client intact from a new host", () => {
    const parsed = chatSubscribeV153.serverFrameSchema.parse(frameOf(true));
    expect(holderOf(parsed).personReaction).toEqual(REACTION);
    expect(holderOf(parsed)).toMatchObject({ toolName: "traycer_react" });
  });

  it("carries a clear (emoji null) to a 1.53 client", () => {
    const frame = frameOf(true);
    const cleared = JSON.parse(
      JSON.stringify(frame).replace(JSON.stringify(REACTION.emoji), "null"),
    );
    const parsed = chatSubscribeV153.serverFrameSchema.parse(cleared);
    expect(holderOf(parsed).personReaction).toEqual({
      messageId: REACTION.messageId,
      emoji: null,
    });
  });

  it("carries an emoji outside the six to a 1.53 client: the wire takes any short string", () => {
    const parsed = chatSubscribeV153.serverFrameSchema.parse(
      withEmoji(frameOf(true), "\u{1F44E}"),
    );
    expect(holderOf(parsed).personReaction).toEqual({
      messageId: REACTION.messageId,
      emoji: "\u{1F44E}",
    });
  });

  it.each([
    ["an empty emoji", ""],
    ["an emoji over 16 characters", "x".repeat(17)],
  ])("refuses %s on a 1.53 client", (_title, emoji) => {
    expect(
      chatSubscribeV153.serverFrameSchema.safeParse(
        withEmoji(frameOf(true), emoji),
      ).success,
    ).toBe(false);
  });

  it("accepts an emoji of exactly 16 characters on a 1.53 client", () => {
    expect(
      chatSubscribeV153.serverFrameSchema.safeParse(
        withEmoji(frameOf(true), "x".repeat(16)),
      ).success,
    ).toBe(true);
  });

  it("is absent for a 1.53 client reading an old host's frame without it", () => {
    const parsed = chatSubscribeV153.serverFrameSchema.parse(frameOf(false));
    expect(Object.hasOwn(holderOf(parsed), "personReaction")).toBe(false);
    expect(holderOf(parsed)).toMatchObject({ toolName: "traycer_react" });
  });

  it("is dropped by 1.52's own frozen schema, keeping the rest of the frame", () => {
    const parsed = chatSubscribeV152.serverFrameSchema.parse(frameOf(true));
    expect(Object.hasOwn(holderOf(parsed), "personReaction")).toBe(false);
    expect(holderOf(parsed)).toEqual(
      holderOf(chatSubscribeV152.serverFrameSchema.parse(frameOf(false))),
    );
  });
});
