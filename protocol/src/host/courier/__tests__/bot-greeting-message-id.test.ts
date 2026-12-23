import { describe, expect, it } from "vitest";
import {
  botGreetingMessageId,
  isBotGreetingMessage,
  isBotGreetingMessageId,
} from "@traycer/protocol/host/courier/constants";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";

describe("bot greeting message ids", () => {
  it("round-trips a chat's id and recognises only greeting ids", () => {
    const id = botGreetingMessageId("chat-1");
    expect(id).toBe("bot-greeting:chat-1");
    expect(isBotGreetingMessageId(id)).toBe(true);
    expect(isBotGreetingMessageId("chat-1")).toBe(false);
    expect(isBotGreetingMessageId("a-bot-greeting:chat-1")).toBe(false);
  });
});

describe("isBotGreetingMessage", () => {
  it.each([
    [
      "the reserved id from Traycer",
      botGreetingMessageId("chat-1"),
      TRAYCER_SYSTEM_SENDER_AGENT_ID,
      true,
    ],
    [
      "the reserved id from another sender",
      botGreetingMessageId("chat-1"),
      "agent-7",
      false,
    ],
    [
      "the reserved id with no sender",
      botGreetingMessageId("chat-1"),
      null,
      false,
    ],
    [
      "an ordinary id from Traycer",
      "message-1",
      TRAYCER_SYSTEM_SENDER_AGENT_ID,
      false,
    ],
  ] as const)("%s: %s", (_case, messageId, senderAgentId, expected) => {
    expect(isBotGreetingMessage({ messageId, senderAgentId })).toBe(expected);
  });
});
