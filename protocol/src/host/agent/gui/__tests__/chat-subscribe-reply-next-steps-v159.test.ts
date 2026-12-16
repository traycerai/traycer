import { describe, expect, it } from "vitest";
import { accumulateEvent } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import {
  chatSubscribeV158,
  chatSubscribeV159,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import type { ToolCallBlock } from "@traycer/protocol/persistence/epic/content-blocks";

/**
 * A reply's `nextSteps` ride the tool block and its completion from
 * `chat.subscribe@1.59`; a 1.58 peer receives both without them.
 */

const NEXT_STEPS = ["Go ahead", "Hold off"];

const SEND = {
  receiverAgentId: "person",
  message: "Ready when you are.",
  responseId: null,
  expectReply: false,
};

const COMPLETION = {
  type: "tool_call.completed" as const,
  blockId: "reply-1",
  timestamp: 5,
  toolName: "traycer_reply",
  agentMessageSend: SEND,
  imageResults: [],
  nextSteps: NEXT_STEPS,
};

function completionFrame(): ProjectedChatSubscribeServerFrame {
  return {
    kind: "blockDelta",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    event: COMPLETION,
  };
}

function rangeFrame(): ProjectedChatSubscribeServerFrame {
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
      messages: [
        {
          role: "assistant",
          messageId: "assistant-1",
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
              agentMessageSend: SEND,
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
          turnId: "turn-1",
          usage: null,
          reasoningEffort: null,
          serviceTier: null,
          envCredentialVar: null,
          imageResolutions: [],
        },
      ],
      events: [],
      rowContext: {},
      reachedStart: true,
      reachedEnd: true,
    },
  };
}

/** What a peer of `contract` parses from the host's frame. */
function parsedFor(
  contract: typeof chatSubscribeV158 | typeof chatSubscribeV159,
  frame: ProjectedChatSubscribeServerFrame,
): unknown {
  return contract.serverFrameSchema.parse(
    projectChatServerFrameForVersion(frame, contract.schemaVersion),
  );
}

function nextStepsOfCompletion(parsed: unknown): unknown {
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const event: unknown = Reflect.get(parsed, "event");
  return typeof event === "object" && event !== null
    ? Reflect.get(event, "nextSteps")
    : undefined;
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

describe("chat.subscribe next steps on a reply", () => {
  it("reach a 1.59 peer on the completion and on the stored row", () => {
    expect(
      nextStepsOfCompletion(parsedFor(chatSubscribeV159, completionFrame())),
    ).toEqual(NEXT_STEPS);
    expect(nextStepsOfRow(parsedFor(chatSubscribeV159, rangeFrame()))).toEqual(
      NEXT_STEPS,
    );
  });

  it("are left off the completion and the stored row a 1.58 peer receives", () => {
    expect(
      nextStepsOfCompletion(parsedFor(chatSubscribeV158, completionFrame())),
    ).toBeUndefined();
    expect(
      nextStepsOfRow(parsedFor(chatSubscribeV158, rangeFrame())),
    ).toBeUndefined();
  });
});

describe("accumulateEvent nextSteps", () => {
  function replyBlock(
    completion: Omit<typeof COMPLETION, "nextSteps"> & {
      nextSteps?: string[];
    },
  ): ToolCallBlock {
    const started = accumulateEvent([], {
      type: "tool_call.started",
      blockId: "reply-1",
      timestamp: 1,
      toolName: "traycer_reply",
      agentMessageSend: SEND,
    });
    const [block] = accumulateEvent(started, completion);
    if (block?.type !== "tool_call") throw new Error("expected a tool call");
    return block;
  }

  it("keeps the steps from the completion on the block", () => {
    expect(replyBlock(COMPLETION).nextSteps).toEqual(NEXT_STEPS);
  });

  it("leaves no key on a block whose completion carries none", () => {
    const { nextSteps: _steps, ...withoutSteps } = COMPLETION;
    expect(Object.hasOwn(replyBlock(withoutSteps), "nextSteps")).toBe(false);
  });
});
