import { describe, expect, it } from "vitest";
import type { ChatRolePlace } from "@traycer/protocol/host/epic/chat-role-change";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";

const contract = hostRpcRegistry["epic.chatChoices"][1].versions[0].contract;
const bot = { kind: "bot" as const };
const worker = { kind: "agent" as const, botChatId: "bot-1" };
const thread = {
  kind: "thread" as const,
  botChatId: "bot-1",
  parentChatId: "parent",
};
const choice = (chatId: string) => ({ chatId, place: bot, threadsTold: true });
const choiceAt = (
  chatId: string,
  place: ChatRolePlace,
  threadsTold: boolean,
) => ({ chatId, place, threadsTold });
const waiting = (chatId: string) => ({ ...choice(chatId), status: "waiting" });
const refusal = {
  reason: "future-reason",
  connections: [{ provider: "future-provider", kind: "channel" }],
};
const refused = (chatId: string) => ({ chatId, ...refusal });
const withChoices = (choices: unknown[]) => ({ ...answer, choices });
const withRefused = (refused: unknown[]) => ({ ...answer, refused });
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
    choice("bot-1"),
    choiceAt("worker-1", worker, false),
    choiceAt("thread-1", thread, true),
  ],
};
const answer = {
  kind: "choices",
  mark: "mark-1",
  open: true,
  choices: [
    waiting("waiting"),
    { ...choice("already"), status: "already-there" },
    {
      ...choice("changed"),
      status: "changed",
      undo: { undoId: "undo-1", until: 10 },
    },
    { ...choice("changed-no-undo"), status: "changed", undo: null },
    { ...choice("refused-choice"), status: "refused", ...refusal },
  ],
  refused: [refused("refused-chat")],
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
    ["save with bot, worker and thread", request],
    [
      "false threadsTold",
      { ...request, choices: [choiceAt("worker", worker, false)] },
    ],
    ["empty list", { ...request, choices: [] }],
    [
      "different thread parent",
      { ...request, choices: [choiceAt("thread", thread, true)] },
    ],
  ])("round trips %s", (_name, value) =>
    roundTrip(contract.requestSchema, value),
  );

  it.each([
    ["all choice statuses and refused rows with unknown text", answer],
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
    [
      "missing threadsTold",
      { ...request, choices: [{ chatId: "chat-1", place: bot }] },
    ],
    [
      "duplicate request chatId",
      { ...request, choices: [choice("chat-1"), choice("chat-1")] },
    ],
    [
      "101 request rows",
      {
        ...request,
        choices: Array.from({ length: 101 }, (_, i) => choice(`chat-${i}`)),
      },
    ],
  ])("refuses request: %s", (_name, value) =>
    reject(contract.requestSchema, value),
  );

  it.each([
    [
      "duplicate choice chatId",
      { ...answer, choices: [waiting("x"), waiting("x")] },
    ],
    [
      "duplicate refused chatId",
      { ...answer, refused: [refused("x"), refused("x")] },
    ],
    ["101 choice rows", withChoices(waitingRows(101))],
    ["101 refusal rows", withRefused(refusedRows(101))],
    [
      "changed without undo",
      { ...answer, choices: [{ ...choice("changed"), status: "changed" }] },
    ],
    [
      "missing refusal reason",
      { ...answer, refused: [{ chatId: "chat-1", connections: [] }] },
    ],
    [
      "missing refusal connections",
      { ...answer, refused: [{ chatId: "chat-1", reason: "busy" }] },
    ],
    [
      "unknown status",
      { ...answer, choices: [{ ...choice("chat-1"), status: "future" }] },
    ],
    ["unknown place", withChoices([{ ...waiting("x"), place: unknownPlace }])],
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
    const choices = Array.from({ length: 100 }, (_, i) => choice(`chat-${i}`));
    expect(
      contract.requestSchema.safeParse({ ...request, choices }).success,
    ).toBe(true);
    expect(
      contract.responseSchema.safeParse({
        ...answer,
        choices: choices.map((row) => ({ ...row, status: "waiting" })),
      }).success,
    ).toBe(true);
  });
});
