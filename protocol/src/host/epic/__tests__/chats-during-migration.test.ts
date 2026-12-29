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
        canChoose: false,
      },
      {
        chatId: "chat-agent",
        title: "Agent",
        parentChatId: "chat-bot",
        createdAt: 101,
        archived: false,
        role: { kind: "agent" },
        canChoose: true,
      },
      {
        chatId: "chat-thread",
        title: "Thread",
        parentChatId: "chat-agent",
        createdAt: 102,
        archived: false,
        role: { kind: "thread", botChatId: "chat-bot" },
        canChoose: false,
      },
      {
        chatId: "chat-unknown",
        title: "",
        parentChatId: null,
        createdAt: 103,
        archived: true,
        role: null,
        canChoose: false,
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

  it("refuses a chat row without canChoose", () => {
    const { canChoose: _canChoose, ...chat } = answer.chats[0];
    expect(() =>
      listChatsDuringMigrationResponseSchema.parse({
        ...answer,
        chats: [chat],
      }),
    ).toThrow();
  });

  it("accepts a thread under a role-unknown chat and a worker under that thread", () => {
    const result = {
      ...answer,
      chats: [
        {
          chatId: "bot",
          title: "Bot",
          parentChatId: null,
          createdAt: 1,
          archived: false,
          role: { kind: "bot" },
          canChoose: false,
        },
        {
          chatId: "unknown",
          title: "Unknown",
          parentChatId: null,
          createdAt: 2,
          archived: false,
          role: null,
          canChoose: true,
        },
        {
          chatId: "thread",
          title: "Thread",
          parentChatId: "unknown",
          createdAt: 3,
          archived: false,
          role: { kind: "thread", botChatId: "bot" },
          canChoose: false,
        },
        {
          chatId: "worker",
          title: "Worker",
          parentChatId: "thread",
          createdAt: 4,
          archived: false,
          role: { kind: "agent" },
          canChoose: true,
        },
      ],
    };
    expect(listChatsDuringMigrationResponseSchema.parse(result)).toEqual(
      result,
    );
  });

  it("accepts nested workers listed before their parents", () => {
    const result = {
      ...answer,
      chats: [
        {
          chatId: "child-worker",
          title: "Child worker",
          parentChatId: "parent-worker",
          createdAt: 3,
          archived: false,
          role: { kind: "agent" },
          canChoose: true,
        },
        {
          chatId: "parent-worker",
          title: "Parent worker",
          parentChatId: "bot",
          createdAt: 2,
          archived: false,
          role: { kind: "agent" },
          canChoose: true,
        },
        {
          chatId: "bot",
          title: "Bot",
          parentChatId: null,
          createdAt: 1,
          archived: false,
          role: { kind: "bot" },
          canChoose: false,
        },
      ],
    };
    expect(listChatsDuringMigrationResponseSchema.parse(result)).toEqual(
      result,
    );
  });

  it.each([
    ["a repeated chat id", { chats: [answer.chats[0], answer.chats[0]] }],
    [
      "a thread without its bot id",
      {
        chats: answer.chats.map((chat) =>
          chat.chatId === "chat-thread"
            ? { ...chat, role: { kind: "thread" } }
            : chat,
        ),
      },
    ],
    [
      "an unknown role kind",
      { chats: [{ ...answer.chats[0], role: { kind: "unknown" } }] },
    ],
    ["a missing owner", { ownerUserId: undefined }],
    ["a missing epic id", { epicId: undefined }],
    ["a missing role", { chats: [{ ...answer.chats[0], role: undefined }] }],
    [
      "a parent id outside the answer on a role-unknown chat",
      {
        chats: answer.chats.map((chat) =>
          chat.chatId === "chat-unknown"
            ? { ...chat, parentChatId: "missing" }
            : chat,
        ),
      },
    ],
    [
      "a thread naming a worker as its bot",
      {
        chats: answer.chats.map((chat) =>
          chat.chatId === "chat-thread"
            ? { ...chat, role: { kind: "thread", botChatId: "chat-agent" } }
            : chat,
        ),
      },
    ],
    [
      "a thread naming no chat as its bot",
      {
        chats: answer.chats.map((chat) =>
          chat.chatId === "chat-thread"
            ? { ...chat, role: { kind: "thread", botChatId: "missing" } }
            : chat,
        ),
      },
    ],
    [
      "a thread naming a role-unknown chat as its bot",
      {
        chats: answer.chats.map((chat) =>
          chat.chatId === "chat-thread"
            ? {
                ...chat,
                role: { kind: "thread", botChatId: "chat-unknown" },
              }
            : chat,
        ),
      },
    ],
    [
      "a worker with no parent",
      {
        chats: answer.chats.map((chat) =>
          chat.chatId === "chat-agent" ? { ...chat, parentChatId: null } : chat,
        ),
      },
    ],
    [
      "a worker under a role-unknown chat",
      {
        chats: answer.chats.map((chat) =>
          chat.chatId === "chat-agent"
            ? { ...chat, parentChatId: "chat-unknown" }
            : chat,
        ),
      },
    ],
    [
      "two workers standing under each other",
      {
        chats: [
          {
            ...answer.chats[1],
            chatId: "worker-1",
            parentChatId: "worker-2",
          },
          {
            ...answer.chats[1],
            chatId: "worker-2",
            parentChatId: "worker-1",
          },
        ],
      },
    ],
    [
      "two role-unknown chats standing under each other",
      {
        chats: [
          {
            ...answer.chats[3],
            chatId: "unknown-1",
            parentChatId: "unknown-2",
          },
          {
            ...answer.chats[3],
            chatId: "unknown-2",
            parentChatId: "unknown-1",
          },
        ],
      },
    ],
    [
      "a role-unknown chat standing under itself",
      {
        chats: [{ ...answer.chats[3], parentChatId: "chat-unknown" }],
      },
    ],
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
