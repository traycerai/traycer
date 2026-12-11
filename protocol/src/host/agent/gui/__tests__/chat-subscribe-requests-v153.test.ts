import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  chatSubscribeV152,
  chatSubscribeV153,
  type ChatRequest,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatRequestStamp } from "@traycer/protocol/persistence/epic/content-blocks";

/**
 * `chat.subscribe@1.53`: requests an agent raises for a person. 1.52 and older
 * bind frozen blocks and frames, so a stamped row parses there with the stamp
 * gone and a request action is refused.
 */

const recordSchema = z.record(z.string(), z.unknown());
const arraySchema = z.array(z.unknown());

const STAMP: ChatRequestStamp = {
  requestId: "request-1",
  input: {
    title: "Branch",
    fields: [
      {
        fieldId: "field-1",
        label: "Which branch?",
        details: "Releases ship from `main`.",
        type: "choice",
        options: [
          {
            id: "main",
            label: "main",
            description: "The release branch",
            preview: "```sh\ngit switch main\n```",
          },
        ],
        allowsCustomAnswer: true,
        pick: null,
      },
    ],
  },
  secret: null,
  settlement: {
    outcome: "denied",
    at: 7,
    by: "owner",
    answers: [],
    note: "Not on main",
  },
};

const PERMISSION_REQUEST: ChatRequest = {
  id: "request-1",
  kind: "permission",
  blockId: "block-1",
  responders: "owner",
  settlement: null,
  payload: {
    approval: {
      kind: "tool",
      card: {
        approvalId: "approval-1",
        kind: "tool",
        planId: null,
        actions: [],
        toolName: "Bash",
        description: "Run a command",
        input: { command: "git push" },
        requestedAt: 5,
        reason: null,
        reviewing: null,
      },
    },
    allowScopes: ["once", "chat", "always"],
    linkedRequestId: null,
  },
};

const TOOL_CALL_BLOCK = {
  type: "tool_call",
  blockId: "block-1",
  status: "completed",
  timestamp: 5,
  toolName: "Bash",
  error: null,
  request: STAMP,
};

const FILE_CHANGE_BLOCK = {
  type: "file_change",
  blockId: "block-2",
  status: "completed",
  timestamp: 5,
  filePath: "src/a.ts",
  operation: "edit",
  diffSource: "none",
  reason: "denied",
  request: STAMP,
};

function rangeFrame(block: Record<string, unknown>): Record<string, unknown> {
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
            displayName: "Coder",
          },
          blocks: [block],
          startedAt: 1,
          timestamp: 6,
          turnId: "turn-1",
          usage: null,
        },
      ],
      events: [],
      rowContext: {},
      reachedStart: true,
      reachedEnd: true,
    },
  };
}

function firstBlock(parsed: unknown): Record<string, unknown> {
  const range = recordSchema.parse(recordSchema.parse(parsed).range);
  const message = recordSchema.parse(arraySchema.parse(range.messages)[0]);
  return recordSchema.parse(arraySchema.parse(message.blocks)[0]);
}

const decideFrame = {
  kind: "requestDecide",
  hasBinaryPayload: false,
  epicId: "epic-1",
  chatId: "chat-1",
  clientActionId: "action-1",
  requestId: "request-1",
  decision: "deny",
  note: "Not on main",
};

describe("chat.subscribe@1.53", () => {
  it("carries a request from requestOpened to a 1.53 client unchanged", () => {
    const frame = {
      kind: "requestOpened",
      hasBinaryPayload: false,
      epicId: "epic-1",
      chatId: "chat-1",
      request: PERMISSION_REQUEST,
    };
    expect(chatSubscribeV153.serverFrameSchema.parse(frame)).toEqual(frame);
    expect(chatSubscribeV152.serverFrameSchema.safeParse(frame).success).toBe(
      false,
    );
  });

  it.each([
    ["tool_call", TOOL_CALL_BLOCK],
    ["file_change", FILE_CHANGE_BLOCK],
  ])(
    "keeps a %s row's request stamp on 1.53 and strips it on 1.52",
    (_type, block) => {
      const frame = rangeFrame(block);
      expect(
        firstBlock(chatSubscribeV153.serverFrameSchema.parse(frame)).request,
      ).toEqual(STAMP);
      expect(
        firstBlock(chatSubscribeV152.serverFrameSchema.parse(frame)),
      ).not.toHaveProperty("request");
    },
  );

  it("keeps a secret request's name and reason on its tool_call row", () => {
    const stamp: ChatRequestStamp = {
      requestId: "request-2",
      input: null,
      secret: { name: "STRIPE_KEY", reason: "To run the billing tests" },
      settlement: null,
    };
    const frame = rangeFrame({ ...TOOL_CALL_BLOCK, request: stamp });
    expect(
      firstBlock(chatSubscribeV153.serverFrameSchema.parse(frame)).request,
    ).toEqual(stamp);
  });

  it("accepts a request decision from a 1.53 client and refuses it on 1.52", () => {
    expect(chatSubscribeV153.clientFrameSchema.parse(decideFrame)).toEqual(
      decideFrame,
    );
    expect(
      chatSubscribeV152.clientFrameSchema.safeParse(decideFrame).success,
    ).toBe(false);
  });
});
