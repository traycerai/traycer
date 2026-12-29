import { describe, expect, it } from "vitest";
import type { ChatChoicePlace } from "@traycer/protocol/host/epic/chat-choices";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";

const contract = hostRpcRegistry["epic.chatChoices"][1].versions[0].contract;
const bot = { kind: "bot" as const };
const thread = {
  kind: "thread" as const,
  botChatId: "bot-1",
};
const worker = { kind: "agent" as const, botChatId: "bot-1" };
const choice = (chatId: string, place: ChatChoicePlace) => ({ chatId, place });
const waiting = (chatId: string) => ({
  ...choice(chatId, bot),
  parentChatId: null,
  status: "waiting",
});
const refusal = {
  reason: "future-reason",
  connections: [{ provider: "future-provider", kind: "channel" }],
};
const refused = (chatId: string) => ({ chatId, ...refusal });
const withChoices = (rows: unknown[]) => ({ ...answer, choices: rows });
const withRefused = (rows: unknown[]) => ({ ...answer, refused: rows });
const waitingRows = (count: number) =>
  Array.from({ length: count }, (_, i) => waiting(`chat-${i}`));
const refusedRows = (count: number) =>
  Array.from({ length: count }, (_, i) => refused(`chat-${i}`));
const unknownPlace = { kind: "future" };
const unknownConnection = { provider: "slack", kind: "future" };
const request = {
  kind: "save",
  epicId: "epic-1",
  mark: "mark-1",
  choices: [
    choice("bot-1", bot),
    choice("worker-1", worker),
    choice("thread-1", thread),
  ],
};
const answer = {
  kind: "choices",
  mark: "mark-1",
  open: true,
  choices: [
    { ...choice("bot-1", bot), parentChatId: null, status: "waiting" },
    {
      ...choice("worker-1", worker),
      parentChatId: "worker-parent",
      status: "waiting",
    },
    {
      ...choice("thread-1", thread),
      parentChatId: "bot-1",
      status: "waiting",
    },
  ],
  refused: [refused("refused-chat")],
};
const closedAnswer = {
  ...answer,
  open: false,
  choices: [
    waiting("bot-1"),
    {
      ...choice("closed-worker", worker),
      parentChatId: "bot-1",
      status: "changed",
    },
    {
      ...choice("closed-thread", thread),
      parentChatId: "bot-1",
      status: "refused",
      ...refusal,
    },
  ],
  refused: [],
};
const roundTrip = (
  schema: { parse: (input: unknown) => unknown },
  value: unknown,
) => expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
const reject = (
  schema: { safeParse: (value: unknown) => { success: boolean } },
  value: unknown,
) => expect(schema.safeParse(value).success).toBe(false);

describe("epic.chatChoices@1.0 registered contract", () => {
  it.each([
    ["read", { kind: "read", epicId: "epic-1" }],
    ["save with bot, worker, and thread", request],
    ["save with nobody choosing", { ...request, choices: [] }],
  ])("round trips %s", (_name, value) =>
    roundTrip(contract.requestSchema, value),
  );

  it.each([
    ["open choices wait at their chosen places", answer],
    ["closed choices show each status", closedAnswer],
    [
      "empty open list when nobody chooses",
      { ...answer, choices: [], refused: [] },
    ],
    [
      "late choice after choices close",
      { ...answer, open: false, choices: [], refused: [] },
    ],
    ["none", { kind: "none", reason: "future reason" }],
  ])("round trips answer: %s", (_name, value) =>
    roundTrip(contract.responseSchema, value),
  );

  it.each([
    [
      "missing mark",
      { kind: "save", epicId: "epic-1", choices: request.choices },
    ],
    ["empty mark", { ...request, mark: "" }],
    ["long mark", { ...request, mark: "x".repeat(257) }],
    ["missing place", { ...request, choices: [{ chatId: "chat-1" }] }],
    [
      "duplicate request chatId",
      { ...request, choices: [choice("chat-1", bot), choice("chat-1", bot)] },
    ],
    [
      "101 request rows",
      {
        ...request,
        choices: Array.from({ length: 101 }, (_, i) =>
          choice(`chat-${i}`, bot),
        ),
      },
    ],
    [
      "unknown request place kind",
      { ...request, choices: [{ chatId: "x", place: unknownPlace }] },
    ],
    [
      "thread without botChatId",
      { ...request, choices: [{ chatId: "x", place: { kind: "thread" } }] },
    ],
    [
      "worker without botChatId",
      { ...request, choices: [{ chatId: "x", place: { kind: "agent" } }] },
    ],
  ])("refuses request: %s", (_name, value) =>
    reject(contract.requestSchema, value),
  );

  it.each([
    ["duplicate choice chatId", withChoices([waiting("x"), waiting("x")])],
    ["duplicate refused chatId", withRefused([refused("x"), refused("x")])],
    ["101 choice rows", withChoices(waitingRows(101))],
    ["101 refusal rows", withRefused(refusedRows(101))],
    [
      "missing refusal reason",
      withRefused([{ chatId: "chat-1", connections: [] }]),
    ],
    [
      "missing refusal connections",
      withRefused([{ chatId: "chat-1", reason: "busy" }]),
    ],
    [
      "unknown status",
      withChoices([
        { ...choice("chat-1", bot), parentChatId: null, status: "future" },
      ]),
    ],
    ["unknown place", withChoices([{ ...waiting("x"), place: unknownPlace }])],
    [
      "waiting choice without parentChatId",
      withChoices([{ chatId: "x", place: bot, status: "waiting" }]),
    ],
    [
      "refused choice without parentChatId",
      withChoices([{ chatId: "x", place: bot, status: "refused", ...refusal }]),
    ],
    [
      "bot with a parent",
      withChoices([
        { ...choice("bot-1", bot), parentChatId: "parent", status: "waiting" },
      ]),
    ],
    [
      "thread whose parent is not its bot",
      withChoices([
        {
          ...choice("thread-1", thread),
          parentChatId: "other-parent",
          status: "waiting",
        },
      ]),
    ],
    [
      "worker with no parent",
      withChoices([
        {
          ...choice("worker-1", worker),
          parentChatId: null,
          status: "waiting",
        },
      ]),
    ],
    [
      "chosen workers standing under each other",
      withChoices([
        {
          ...choice("worker-1", worker),
          parentChatId: "worker-2",
          status: "waiting",
        },
        {
          ...choice("worker-2", worker),
          parentChatId: "worker-1",
          status: "waiting",
        },
      ]),
    ],
    [
      "worker under a chosen worker that stands under its bot",
      withChoices([
        {
          ...choice("worker-1", worker),
          parentChatId: "worker-parent",
          status: "waiting",
        },
        {
          ...choice("worker-parent", worker),
          parentChatId: "bot-1",
          status: "waiting",
        },
      ]),
    ],
    [
      "thread naming a chosen worker as its bot",
      withChoices([
        {
          ...choice("thread-1", { kind: "thread", botChatId: "worker-bot" }),
          parentChatId: "worker-bot",
          status: "waiting",
        },
        {
          ...choice("worker-bot", { kind: "agent", botChatId: "outside-bot" }),
          parentChatId: "outside-parent",
          status: "waiting",
        },
      ]),
    ],
    [
      "unknown connection",
      withRefused([
        { chatId: "x", reason: "busy", connections: [unknownConnection] },
      ]),
    ],
    ["unknown answer", { kind: "future" }],
  ])("refuses answer: %s", (_name, value) =>
    reject(contract.responseSchema, value),
  );

  it("accepts 100 choices in a request and answer", () => {
    const choices = Array.from({ length: 100 }, (_, i) =>
      choice(`chat-${i}`, bot),
    );
    expect(
      contract.requestSchema.safeParse({ ...request, choices }).success,
    ).toBe(true);
    expect(
      contract.responseSchema.safeParse(withChoices(waitingRows(100))).success,
    ).toBe(true);
  });
});
