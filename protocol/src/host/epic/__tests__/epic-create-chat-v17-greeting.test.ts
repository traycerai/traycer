import { describe, expect, it } from "vitest";
import {
  epicCreateChatUpgradeV16ToV17,
  epicCreateChatV16,
  epicCreateChatV17,
} from "@traycer/protocol/host/epic/contracts";
import {
  createChatRequestSchemaV16,
  createChatRequestSchemaV17,
  createChatResponseSchemaV12,
  createChatResponseSchemaV17,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  botGreetingMessageId,
  isBotGreetingMessage,
  isBotGreetingMessageId,
} from "@traycer/protocol/host/courier/constants";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/roles";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";

const baseRequest = {
  epicId: "epic-1",
  parentId: null,
  hostId: "host-1",
  title: "",
  chatId: "chat-1",
};

describe("epic.createChat@1.7 greeting", () => {
  it("is registered as minor 7, upgraded from 1.6", () => {
    const line = hostRpcRegistry["epic.createChat"][1];
    expect(line.versions[7].contract).toBe(epicCreateChatV17);
    expect(line.versions[7].upgradeFromPreviousVersion).toBe(
      epicCreateChatUpgradeV16ToV17,
    );
    expect(epicCreateChatUpgradeV16ToV17.from).toBe(
      epicCreateChatV16.schemaVersion,
    );
  });

  it("parses a live greeting for a personal and a team account", () => {
    const personal = createChatRequestSchemaV17.parse({
      ...baseRequest,
      greeting: {
        kind: "live",
        firstName: "Sam",
        accountContext: { type: "PERSONAL" },
      },
    });
    expect(personal.greeting).toEqual({
      kind: "live",
      firstName: "Sam",
      accountContext: { type: "PERSONAL" },
    });
    const team = createChatRequestSchemaV17.parse({
      ...baseRequest,
      greeting: {
        kind: "live",
        firstName: null,
        accountContext: { type: "TEAM", teamId: "team-1" },
      },
    });
    expect(team.greeting?.firstName).toBeNull();
  });

  it("rejects a greeting of another kind", () => {
    expect(
      createChatRequestSchemaV17.safeParse({
        ...baseRequest,
        greeting: {
          kind: "fixed",
          firstName: null,
          accountContext: { type: "PERSONAL" },
        },
      }).success,
    ).toBe(false);
  });

  it("leaves greeting absent when a 1.6 request is upgraded", () => {
    const upgraded = epicCreateChatUpgradeV16ToV17.upgradeRequest(
      createChatRequestSchemaV16.parse(baseRequest),
    );
    expect(upgraded.greeting).toBeUndefined();
    expect("greeting" in upgraded).toBe(false);
  });

  it("drops greeting when a 1.7 request is read through the 1.6 schema", () => {
    const parsed = createChatRequestSchemaV16.parse({
      ...baseRequest,
      greeting: {
        kind: "live",
        firstName: null,
        accountContext: { type: "PERSONAL" },
      },
    });
    expect("greeting" in parsed).toBe(false);
  });

  it("drops greetingStarted when a 1.7 response is read through the 1.6 schema", () => {
    const answer = { chatId: "chat-1", greetingStarted: true };
    expect(createChatResponseSchemaV17.parse(answer).greetingStarted).toBe(
      true,
    );
    const released = createChatResponseSchemaV12.parse(answer);
    expect(released).toEqual({ chatId: "chat-1" });
    expect("greetingStarted" in released).toBe(false);
  });
});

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
