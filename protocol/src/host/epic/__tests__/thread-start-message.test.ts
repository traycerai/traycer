import { describe, expect, it } from "vitest";
import { threadStartMessageIn } from "@traycer/protocol/host/epic/thread-start-message";
import { THREAD_START_MESSAGE_MAX_CHARS } from "@traycer/protocol/host/epic/thread-starts";
import {
  openMessageSchema,
  type OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";

function person(messageId: string, text: string): OpenMessage {
  return openMessageSchema.parse({
    role: "user",
    messageId,
    sender: { type: "user", userId: "user-1" },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
    },
    timestamp: 1,
    sessionAnchor: null,
  });
}

function bot(blocks: ReadonlyArray<object>): OpenMessage {
  return openMessageSchema.parse({
    role: "assistant",
    messageId: "bot-message",
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Bot",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks,
    startedAt: 1,
    timestamp: 1,
    turnId: null,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  });
}

function textBlock(blockId: string, text: string) {
  return {
    type: "text",
    blockId,
    status: "completed",
    timestamp: 1,
    text,
    providerNotice: null,
  };
}

describe("threadStartMessageIn", () => {
  it("finds a person's message by its id and a bot's bubble by its block", () => {
    const messages = [
      person("person-message", "Ship it"),
      bot([textBlock("first", "On it."), textBlock("second", "**Done.**")]),
    ];
    expect(threadStartMessageIn(messages, "person-message")).toEqual({
      from: "person",
      text: "Ship it",
    });
    expect(threadStartMessageIn(messages, "second")).toEqual({
      from: "bot",
      text: "**Done.**",
    });
    expect(threadStartMessageIn(messages, "bot-message")).toBeNull();
  });

  it("gives a bot's sent message the text it sent", () => {
    const sent = {
      type: "tool_call",
      blockId: "send",
      status: "completed",
      timestamp: 1,
      toolName: "traycer_reply",
      input: {},
      inputSummary: "",
      error: null,
      agentMessageSend: {
        receiverAgentId: "person",
        message: "It is merged.",
        responseId: null,
        expectReply: false,
      },
    };
    expect(threadStartMessageIn([bot([sent])], "send")).toEqual({
      from: "bot",
      text: "It is merged.",
    });
  });

  it("gives nothing for blank text, and cuts one past the reply's limit", () => {
    expect(
      threadStartMessageIn([bot([textBlock("blank", " \n")])], "blank"),
    ).toBeNull();
    const long = threadStartMessageIn(
      [
        bot([
          textBlock("long", "a".repeat(THREAD_START_MESSAGE_MAX_CHARS + 1)),
        ]),
      ],
      "long",
    );
    expect(long?.text).toHaveLength(THREAD_START_MESSAGE_MAX_CHARS);
    expect(long?.text.endsWith("…")).toBe(true);
  });

  it("does not cut one in the middle of a character", () => {
    const kept = "a".repeat(THREAD_START_MESSAGE_MAX_CHARS - 2);
    expect(
      threadStartMessageIn([bot([textBlock("long", `${kept}😀b`)])], "long")
        ?.text,
    ).toBe(`${kept}…`);
  });
});
