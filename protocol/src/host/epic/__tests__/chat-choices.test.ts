import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";

const contract = hostRpcRegistry["epic.chatChoices"][1].versions[0].contract;
const requestId = "123e4567-e89b-42d3-a456-426614174000";
const threadPlace = {
  kind: "thread" as const,
  botChatId: "bot-1",
  parentChatId: "bot-1",
};
const save = {
  kind: "save" as const,
  epicId: "epic-1",
  life: "life-1",
  requestId,
  place: threadPlace,
  chats: [{ chatId: "chat-1", seen: 0, threadsTold: true }],
};
const takeBack = {
  kind: "takeBack" as const,
  epicId: "epic-1",
  life: "life-1",
  requestId,
  chats: [{ chatId: "chat-1", seen: 0 }],
};

function response(overrides: Record<string, unknown>) {
  return {
    kind: "choices",
    life: "life-1",
    number: 2,
    open: true,
    places: ["bot", "agent", "thread"],
    results: [{ chatId: "chat-1", status: "saved" }],
    choices: [
      {
        chatId: "chat-1",
        number: 1,
        status: "waiting",
        place: threadPlace,
        threadsTold: true,
      },
    ],
    undo: [],
    ...overrides,
  };
}

describe("epic.chatChoices@1.0 registered contract", () => {
  it("round trips every request, including both threadsTold values", () => {
    const requests = [
      { kind: "read", epicId: "epic-1" },
      save,
      { ...save, chats: [{ ...save.chats[0], threadsTold: false }] },
      takeBack,
    ];
    for (const request of requests) {
      expect(
        contract.requestSchema.parse(JSON.parse(JSON.stringify(request))),
      ).toEqual(request);
    }
  });

  it("requires a parent bot for a thread place", () => {
    expect(
      contract.requestSchema.safeParse({
        ...save,
        place: { kind: "thread", botChatId: "bot-1" },
      }).success,
    ).toBe(false);
  });

  it("round trips every result and choice status and preserves unknown text", () => {
    const results = [
      { chatId: "saved", status: "saved" },
      { chatId: "back", status: "taken-back" },
      { chatId: "late", status: "too-late" },
      { chatId: "expired", status: "expired" },
      {
        chatId: "refused",
        status: "refused",
        reason: "a future reason",
        connections: [],
      },
    ];
    const choices = [
      {
        chatId: "waiting",
        number: 1,
        status: "waiting",
        place: { kind: "bot" },
        threadsTold: true,
      },
      {
        chatId: "changed",
        number: 2,
        status: "changed",
        place: { kind: "agent", botChatId: "bot-1" },
        threadsTold: false,
      },
      {
        chatId: "already",
        number: 3,
        status: "already-there",
        place: { kind: "bot" },
        threadsTold: true,
      },
      {
        chatId: "refused-choice",
        number: 4,
        status: "refused",
        place: { kind: "bot" },
        threadsTold: false,
        reason: "future",
        connections: [],
      },
      {
        chatId: "back-choice",
        number: 5,
        status: "taken-back",
        place: null,
        threadsTold: false,
      },
    ];
    const undo = [{ chatId: "changed", undoId: "undo-1", until: 10 }];
    const answer = response({ results, choices, undo });
    expect(
      contract.responseSchema.parse(JSON.parse(JSON.stringify(answer))),
    ).toEqual(answer);
    const emptyAnswer = { kind: "none", reason: "future reason text" };
    expect(contract.responseSchema.parse(emptyAnswer)).toEqual(emptyAnswer);
  });

  it("round trips a refusal and its Slack connection in results and choices", () => {
    const connections = [{ provider: "slack", kind: "channel" }];
    const reason = "connected";
    const answer = response({
      results: [{ chatId: "chat-1", status: "refused", reason, connections }],
      choices: [
        {
          chatId: "chat-1",
          number: 1,
          status: "refused",
          place: threadPlace,
          threadsTold: true,
          reason,
          connections,
        },
      ],
    });
    expect(contract.responseSchema.parse(answer)).toEqual(answer);
  });

  it.each([
    ["duplicate save chat", { ...save, chats: [save.chats[0], save.chats[0]] }],
    [
      "101 save chats",
      {
        ...save,
        chats: Array.from({ length: 101 }, (_, i) => ({
          chatId: `chat-${i}`,
          seen: 0,
          threadsTold: true,
        })),
      },
    ],
    ["save without chats", { ...save, chats: [] }],
    [
      "save without seen",
      { ...save, chats: [{ chatId: "chat-1", threadsTold: true }] },
    ],
    [
      "save without threadsTold",
      { ...save, chats: [{ chatId: "chat-1", seen: 0 }] },
    ],
    ["save without life", (({ life: _life, ...rest }) => rest)(save)],
    [
      "save without requestId",
      (({ requestId: _requestId, ...rest }) => rest)(save),
    ],
    [
      "save with a life over 256 characters",
      { ...save, life: "x".repeat(257) },
    ],
    [
      "duplicate takeBack chat",
      { ...takeBack, chats: [takeBack.chats[0], takeBack.chats[0]] },
    ],
    ["takeBack without chats", { ...takeBack, chats: [] }],
    ["takeBack without seen", { ...takeBack, chats: [{ chatId: "chat-1" }] }],
    ["takeBack without life", (({ life: _life, ...rest }) => rest)(takeBack)],
    [
      "takeBack without requestId",
      (({ requestId: _requestId, ...rest }) => rest)(takeBack),
    ],
    [
      "takeBack with 101 chats",
      {
        ...takeBack,
        chats: Array.from({ length: 101 }, (_, i) => ({
          chatId: `chat-${i}`,
          seen: 0,
        })),
      },
    ],
  ])("refuses %s", (_name, request) => {
    expect(contract.requestSchema.safeParse(request).success).toBe(false);
  });

  it("accepts 100 chats in both press requests and results", () => {
    const saveAtLimit = {
      ...save,
      chats: Array.from({ length: 100 }, (_, i) => ({
        chatId: `chat-${i}`,
        seen: 0,
        threadsTold: false,
      })),
    };
    const backAtLimit = {
      ...takeBack,
      chats: Array.from({ length: 100 }, (_, i) => ({
        chatId: `chat-${i}`,
        seen: 0,
      })),
    };
    expect(contract.requestSchema.safeParse(saveAtLimit).success).toBe(true);
    expect(contract.requestSchema.safeParse(backAtLimit).success).toBe(true);
    const resultsAtLimit = Array.from({ length: 100 }, (_, i) => ({
      chatId: `chat-${i}`,
      status: "expired",
    }));
    expect(
      contract.responseSchema.safeParse(
        response({ results: resultsAtLimit, choices: [] }),
      ).success,
    ).toBe(true);
  });

  it("refuses 101 results", () => {
    const results = Array.from({ length: 101 }, (_, i) => ({
      chatId: `chat-${i}`,
      status: "expired",
    }));
    expect(
      contract.responseSchema.safeParse(response({ results, choices: [] }))
        .success,
    ).toBe(false);
  });

  it.each([
    [
      "duplicate results",
      response({
        results: [
          { chatId: "x", status: "saved" },
          { chatId: "x", status: "expired" },
        ],
      }),
    ],
    [
      "duplicate choices",
      response({ choices: [response({}).choices[0], response({}).choices[0]] }),
    ],
    [
      "duplicate undo",
      response({
        choices: [
          {
            chatId: "x",
            number: 1,
            status: "changed",
            place: { kind: "bot" },
            threadsTold: true,
          },
        ],
        undo: [
          { chatId: "x", undoId: "a", until: 1 },
          { chatId: "x", undoId: "b", until: 2 },
        ],
      }),
    ],
    [
      "taken-back with a place",
      response({
        choices: [
          {
            chatId: "x",
            number: 1,
            status: "taken-back",
            place: { kind: "bot" },
            threadsTold: false,
          },
        ],
      }),
    ],
    [
      "taken-back with threadsTold true",
      response({
        choices: [
          {
            chatId: "x",
            number: 1,
            status: "taken-back",
            place: null,
            threadsTold: true,
          },
        ],
      }),
    ],
    [
      "another status with a null place",
      response({
        choices: [
          {
            chatId: "x",
            number: 1,
            status: "waiting",
            place: null,
            threadsTold: false,
          },
        ],
      }),
    ],
    [
      "undo for a choice that did not change",
      response({ undo: [{ chatId: "chat-1", undoId: "undo-1", until: 1 }] }),
    ],
    [
      "unnamed place kind",
      response({
        choices: [
          {
            chatId: "x",
            number: 1,
            status: "waiting",
            place: { kind: "future" },
            threadsTold: false,
          },
        ],
      }),
    ],
  ])("refuses %s", (_name, answer) => {
    expect(contract.responseSchema.safeParse(answer).success).toBe(false);
  });
});
