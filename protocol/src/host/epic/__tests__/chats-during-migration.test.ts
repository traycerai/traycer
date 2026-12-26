import { describe, expect, it } from "vitest";
import { listChatsDuringMigrationResponseSchema } from "@traycer/protocol/host/epic/chats-during-migration";

describe("epic.listChatsDuringMigration@1.0", () => {
  const answer = {
    kind: "chats",
    epicId: "epic-1",
    ownerUserId: "user-1",
    chats: [
      {
        chatId: "chat-bot",
        title: "Bot",
        parentChatId: null,
        createdAt: 100,
        archived: false,
        role: { kind: "bot" },
      },
      {
        chatId: "chat-agent",
        title: "Agent",
        parentChatId: "chat-bot",
        createdAt: 101,
        archived: false,
        role: { kind: "agent" },
      },
      {
        chatId: "chat-thread",
        title: "Thread",
        parentChatId: "chat-agent",
        createdAt: 102,
        archived: false,
        role: { kind: "thread", botChatId: "chat-bot" },
      },
      {
        chatId: "chat-unknown",
        title: "",
        parentChatId: null,
        createdAt: 103,
        archived: true,
        role: null,
      },
    ],
  };

  it("parses every chat role and optional value exactly", () => {
    expect(listChatsDuringMigrationResponseSchema.parse(answer)).toEqual(
      answer,
    );
  });

  it("accepts an empty chat list", () => {
    expect(
      listChatsDuringMigrationResponseSchema.parse({ ...answer, chats: [] }),
    ).toEqual({ ...answer, chats: [] });
  });

  it.each([
    ["a repeated chat id", { chats: [answer.chats[0], answer.chats[0]] }],
    [
      "a thread without its bot id",
      { chats: [{ ...answer.chats[2], role: { kind: "thread" } }] },
    ],
    [
      "an unknown role kind",
      { chats: [{ ...answer.chats[0], role: { kind: "unknown" } }] },
    ],
    ["a missing owner", { ownerUserId: undefined }],
    ["a missing epic id", { epicId: undefined }],
    ["a missing role", { chats: [{ ...answer.chats[0], role: undefined }] }],
  ])("refuses %s", (_name, changes) => {
    expect(() =>
      listChatsDuringMigrationResponseSchema.parse({ ...answer, ...changes }),
    ).toThrow();
  });

  it("reads an unknown none reason as text", () => {
    const result = { kind: "none", reason: "future-reason" };
    expect(listChatsDuringMigrationResponseSchema.parse(result)).toEqual(
      result,
    );
  });

  it("refuses an empty none reason", () => {
    expect(() =>
      listChatsDuringMigrationResponseSchema.parse({
        kind: "none",
        reason: "",
      }),
    ).toThrow();
  });
});
