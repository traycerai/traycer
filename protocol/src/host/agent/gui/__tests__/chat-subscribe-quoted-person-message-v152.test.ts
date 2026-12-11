import { describe, expect, it } from "vitest";
import { z } from "zod";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import {
  chatSubscribeV151,
  chatSubscribeV152,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  ContentBlock,
  ToolCallBlock,
  ToolCallQuotedPersonMessage,
} from "@traycer/protocol/persistence/epic/content-blocks";

/**
 * `chat.subscribe@1.52`: `quotedPersonMessage` on a send's `tool_call` block and
 * on its `tool_call.completed` event - the person's message the send answers.
 * 1.51 and older bind frozen copies without the key, so a frame carrying it
 * parses there with the key gone; a frame without it reads on 1.52 with no
 * quote and no error.
 */

const line = hostStreamRpcRegistry["chat.subscribe"][1];

const QUOTE: ToolCallQuotedPersonMessage = {
  messageId: "person-msg-1",
  text: "Can you check the deploy?",
  senderUserId: "user-1",
};

const recordSchema = z.record(z.string(), z.unknown());
const arraySchema = z.array(z.unknown());

function asRecord(value: unknown): Record<string, unknown> {
  return recordSchema.parse(value);
}

function toolCall(withQuote: boolean): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId: "block-1",
    status: "completed",
    timestamp: 5,
    toolName: "traycer_send_message",
    error: null,
    ...(withQuote ? { quotedPersonMessage: QUOTE } : {}),
  };
}

function assistantRow(withQuote: boolean): Record<string, unknown> {
  return {
    role: "assistant",
    messageId: "assistant-1",
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: "Coder",
    },
    blocks: [toolCall(withQuote)],
    startedAt: 1,
    timestamp: 6,
    turnId: "turn-1",
    usage: null,
  };
}

function snapshotFrame(withQuote: boolean): Record<string, unknown> {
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
      tail: { fromOrdinal: 0, messages: [assistantRow(withQuote)], events: [] },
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

function rangeFrame(withQuote: boolean): Record<string, unknown> {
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
      messages: [assistantRow(withQuote)],
      events: [],
      rowContext: {},
      reachedStart: true,
      reachedEnd: true,
    },
  };
}

function blockDeltaFrame(withQuote: boolean): Record<string, unknown> {
  return {
    kind: "blockDelta",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    event: {
      type: "tool_call.completed",
      blockId: "block-1",
      timestamp: 5,
      toolName: "traycer_send_message",
      ...(withQuote ? { quotedPersonMessage: QUOTE } : {}),
    },
  };
}

type Carrier = readonly [
  name: string,
  frameOf: (withQuote: boolean) => Record<string, unknown>,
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

describe("chat.subscribe@1.52 registration", () => {
  it("is registered, with its own contract and 1.51's open request and client frames", () => {
    expect(line.latestMinor).toBeGreaterThanOrEqual(52);
    expect(line.versions[52].contract).toBe(chatSubscribeV152);
    expect(chatSubscribeV152.schemaVersion).toEqual({ major: 1, minor: 52 });
    expect(chatSubscribeV152.openRequestSchema).toBe(
      chatSubscribeV151.openRequestSchema,
    );
    expect(chatSubscribeV152.clientFrameSchema).toBe(
      chatSubscribeV151.clientFrameSchema,
    );
    expect(chatSubscribeV152.serverFrameSchema).not.toBe(
      chatSubscribeV151.serverFrameSchema,
    );
  });
});

describe.each(CARRIERS)("the quote on %s", (_name, frameOf, holderOf) => {
  it("reaches a 1.52 client intact from a new host", () => {
    const parsed = chatSubscribeV152.serverFrameSchema.parse(frameOf(true));
    expect(holderOf(parsed).quotedPersonMessage).toEqual(QUOTE);
    expect(holderOf(parsed)).toMatchObject({
      toolName: "traycer_send_message",
    });
  });

  it("is absent for a 1.52 client reading an old host's frame without it", () => {
    const parsed = chatSubscribeV152.serverFrameSchema.parse(frameOf(false));
    expect(Object.hasOwn(holderOf(parsed), "quotedPersonMessage")).toBe(false);
    expect(holderOf(parsed)).toMatchObject({
      toolName: "traycer_send_message",
    });
  });

  it("is dropped by 1.51's own schema, keeping the rest of the frame", () => {
    const parsed = chatSubscribeV151.serverFrameSchema.parse(frameOf(true));
    expect(Object.hasOwn(holderOf(parsed), "quotedPersonMessage")).toBe(false);
    expect(holderOf(parsed)).toEqual(
      holderOf(chatSubscribeV151.serverFrameSchema.parse(frameOf(false))),
    );
  });
});

describe("accumulateEvent quotedPersonMessage", () => {
  function started(blocks: ContentBlock[]): ContentBlock[] {
    return accumulateEvent(blocks, {
      type: "tool_call.started",
      blockId: "tc1",
      timestamp: 1,
      toolName: "traycer_send_message",
      agentMessageSend: null,
    });
  }

  function completed(
    blocks: ContentBlock[],
    quotedPersonMessage: ToolCallQuotedPersonMessage | undefined,
  ): ContentBlock[] {
    return accumulateEvent(blocks, {
      type: "tool_call.completed",
      blockId: "tc1",
      timestamp: 2,
      toolName: "traycer_send_message",
      agentMessageSend: null,
      imageResults: [],
      ...(quotedPersonMessage === undefined ? {} : { quotedPersonMessage }),
    });
  }

  function onlyToolCall(blocks: ContentBlock[]): ToolCallBlock {
    const block = blocks[0];
    if (blocks.length !== 1 || block.type !== "tool_call") {
      throw new Error("expected exactly one tool_call block");
    }
    return block;
  }

  it("sets the quote on the started block when the completion carries it", () => {
    const block = onlyToolCall(completed(started([]), QUOTE));
    expect(block.quotedPersonMessage).toEqual(QUOTE);
  });

  it("keeps the quote through a re-completion that omits it", () => {
    const first = completed(started([]), QUOTE);
    const block = onlyToolCall(completed(first, undefined));
    expect(block.quotedPersonMessage).toEqual(QUOTE);
  });

  it("leaves the key off a started block whose completion carries none", () => {
    const block = onlyToolCall(completed(started([]), undefined));
    expect(Object.hasOwn(block, "quotedPersonMessage")).toBe(false);
  });

  it("sets the quote on a block created by a completion with no start", () => {
    const block = onlyToolCall(completed([], QUOTE));
    expect(block.quotedPersonMessage).toEqual(QUOTE);
  });

  it("leaves the key off a block created by a completion with no start and no quote", () => {
    const block = onlyToolCall(completed([], undefined));
    expect(Object.hasOwn(block, "quotedPersonMessage")).toBe(false);
  });
});
