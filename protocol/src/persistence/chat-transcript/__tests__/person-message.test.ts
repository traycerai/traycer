import { describe, expect, it } from "vitest";
import {
  isSendToPerson,
  personMessageOf,
  personReactionOf,
} from "@traycer/protocol/persistence/chat-transcript/person-message";
import { parseBlock, toolCall } from "./support/focused-records";

function tool(extra: Record<string, unknown>) {
  const block = parseBlock(toolCall(extra));
  if (block.type !== "tool_call") throw new Error("expected tool_call");
  return block;
}

const send = {
  receiverAgentId: "person",
  message: "The saved message",
  responseId: "response-1",
  expectReply: true,
};

describe("personMessageOf", () => {
  it.each([
    [
      "a legacy stamped harness block",
      tool({
        toolName: "mcp__traycer_a2a__traycer_reply",
        agentMessageSend: send,
      }),
      {
        text: "The saved message",
        quote: undefined,
        nextSteps: undefined,
        reading: undefined,
        externalReply: undefined,
        reached: true,
      },
    ],
    [
      "a host-written stamped block",
      tool({
        blockId: "traycer_reply:00000000-0000-4000-8000-000000000001",
        toolName: "traycer_reply",
        agentMessageSend: send,
      }),
      {
        text: "The saved message",
        quote: undefined,
        nextSteps: undefined,
        reading: undefined,
        externalReply: undefined,
        reached: true,
      },
    ],
    [
      "quote, next steps and outside reply",
      tool({
        blockId: "traycer_reply:00000000-0000-4000-8000-000000000002",
        toolName: "traycer_reply",
        agentMessageSend: send,
        quotedPersonMessage: {
          messageId: "person-1",
          text: "Question?",
          senderUserId: "user-1",
        },
        nextSteps: ["Review the patch", "Send the result"],
        reading: "must_read",
        externalReply: { sendId: "external-1", status: "posted" },
      }),
      {
        text: "The saved message",
        quote: {
          messageId: "person-1",
          text: "Question?",
          senderUserId: "user-1",
        },
        nextSteps: ["Review the patch", "Send the result"],
        reading: "must_read",
        externalReply: { sendId: "external-1", status: "posted" },
        reached: true,
      },
    ],
    [
      "streaming",
      tool({ agentMessageSend: send, status: "streaming" }),
      {
        text: "The saved message",
        quote: undefined,
        nextSteps: undefined,
        reading: undefined,
        externalReply: undefined,
        reached: false,
      },
    ],
    [
      "errored with text",
      tool({ agentMessageSend: send, status: "errored", error: "refused" }),
      {
        text: "The saved message",
        quote: undefined,
        nextSteps: undefined,
        reading: undefined,
        externalReply: undefined,
        reached: false,
      },
    ],
    [
      "errored with null error",
      tool({
        agentMessageSend: send,
        status: "errored",
        error: null,
        reading: "skippable",
      }),
      {
        text: "The saved message",
        quote: undefined,
        nextSteps: undefined,
        reading: undefined,
        externalReply: undefined,
        reached: false,
      },
    ],
    [
      "completed with an error",
      tool({ agentMessageSend: send, status: "completed", error: "failed" }),
      {
        text: "The saved message",
        quote: undefined,
        nextSteps: undefined,
        reading: undefined,
        externalReply: undefined,
        reached: false,
      },
    ],
    [
      "send to another agent",
      tool({ agentMessageSend: { ...send, receiverAgentId: "worker-1" } }),
      null,
    ],
    [
      "unstamped reply-tool call",
      tool({ toolName: "mcp__traycer_a2a__traycer_reply" }),
      null,
    ],
    ["absent send stamp", { status: "completed", error: null }, null],
  ] as const)("reads %s", (_name, block, expected) => {
    expect(personMessageOf(block)).toEqual(expected);
  });

  it("keeps the person's message visible when its outside copy was refused", () => {
    expect(
      personMessageOf(
        tool({
          agentMessageSend: send,
          reading: "skippable",
          externalReply: { sendId: "external-1", status: "refused" },
        }),
      ),
    ).toMatchObject({ reached: true, reading: undefined });
  });

  it("reads an unknown persisted mark as absent", () => {
    expect(
      personMessageOf(tool({ agentMessageSend: send, reading: "later" })),
    ).toMatchObject({ reached: true, reading: undefined });
  });
});

describe("isSendToPerson", () => {
  it.each([
    [
      "person",
      {
        receiverAgentId: "person",
        message: "Hello",
        responseId: null,
        expectReply: false,
      },
      true,
    ],
    [
      "another agent",
      {
        receiverAgentId: "worker-1",
        message: "Hello",
        responseId: null,
        expectReply: false,
      },
      false,
    ],
  ] as const)("recognizes a %s receiver", (_receiver, send, expected) => {
    expect(isSendToPerson(send)).toBe(expected);
  });
});

describe("personReactionOf", () => {
  it.each([
    [
      "emoji",
      tool({ personReaction: { messageId: "person-1", emoji: "👍" } }),
      { messageId: "person-1", emoji: "👍" },
    ],
    [
      "clear",
      tool({ personReaction: { messageId: "person-1", emoji: null } }),
      { messageId: "person-1", emoji: null },
    ],
    ["none", tool({}), null],
  ] as const)("reads %s", (_name, block, expected) => {
    expect(personReactionOf(block)).toEqual(expected);
  });
});
