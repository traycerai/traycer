import { describe, expect, it } from "vitest";
import type { ChatChoicePlace } from "@traycer/protocol/host/epic/chat-choices";
import {
  chat,
  chatsOf,
  choicesAnswer,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";
import { chosenWords, keptWords } from "@/lib/chat-choices/choice-words";
import type {
  ChoicesList,
  LastPress,
} from "@/lib/chat-choices/chat-choices-store";

const botPlace: ChatChoicePlace = { kind: "bot" };
const workerPlace: ChatChoicePlace = { kind: "agent", botChatId: "other" };
const threadPlace: ChatChoicePlace = { kind: "thread", botChatId: "other" };
const chats = chatsOf([
  chat("bot", { title: "Plan the Stripe move", role: { kind: "bot" } }),
  chat("worker", {
    title: "Webhook handler",
    parentChatId: "bot",
    role: { kind: "agent" },
  }),
  chat("grey", { title: "BTW - what is an idempotency key", role: null }),
  chat("other", { title: "Checkout page redesign", role: { kind: "bot" } }),
]);

function press(chatIds: readonly string[], made: ChoicesList): LastPress {
  return { chatIds, before: new Map(), made };
}

describe("chosenWords", () => {
  it.each([
    {
      label: "suggested bot chosen as bot",
      id: "bot",
      place: botPlace,
      words: "will be a bot",
      bot: null,
    },
    {
      label: "suggested worker chosen as bot",
      id: "worker",
      place: botPlace,
      words: "will be a bot",
      bot: null,
    },
    {
      label: "grey chat chosen as thread",
      id: "grey",
      place: threadPlace,
      words: "will be a thread",
      bot: null,
    },
    {
      label: "worker chosen to work for another bot",
      id: "worker",
      place: workerPlace,
      words: "will work for",
      bot: "Checkout page redesign",
    },
    {
      label: "bot chosen as a worker",
      id: "bot",
      place: workerPlace,
      words: "will be a worker",
      bot: null,
    },
    {
      label: "bot chosen as a thread",
      id: "bot",
      place: threadPlace,
      words: "will be a thread",
      bot: null,
    },
    {
      label: "worker chosen as a thread",
      id: "worker",
      place: threadPlace,
      words: "will be a thread",
      bot: null,
    },
    {
      label: "grey chat chosen as a bot",
      id: "grey",
      place: botPlace,
      words: "will be a bot",
      bot: null,
    },
    {
      label: "grey chat chosen as a worker",
      id: "grey",
      place: workerPlace,
      words: "will be a worker",
      bot: null,
    },
  ])("describes $label", ({ id, place, words, bot }) => {
    expect(
      chosenWords(
        press(
          [id],
          choicesAnswer(
            "m1",
            [
              {
                chatId: id,
                place,
                parentChatId: place.kind === "bot" ? null : place.botChatId,
                status: "waiting",
              },
            ],
            true,
          ),
        ),
        chats,
      ),
    ).toEqual({
      name: chats.get(id)?.title,
      words,
      bot,
    });
  });

  it.each([
    ["bot", "bot", "stays a bot"],
    ["worker", "agent", "stays a worker"],
  ] as const)("describes a %s with no remaining choice", (id, role, words) => {
    const list = chatsOf(
      role === "agent"
        ? [
            chat("parent", { role: { kind: "bot" } }),
            chat(id, {
              title: id,
              parentChatId: "parent",
              role: { kind: "agent" },
            }),
          ]
        : [chat(id, { title: id, role: { kind: "bot" } })],
    );
    expect(
      chosenWords(press([id], choicesAnswer("m1", [], true)), list)?.words,
    ).toBe(words);
  });

  it("returns null when the grey chat, chat, or named bot is gone", () => {
    expect(
      chosenWords(press(["grey"], choicesAnswer("m1", [], true)), chats),
    ).toBeNull();
    expect(
      chosenWords(
        press(
          ["missing"],
          choicesAnswer(
            "m1",
            [
              {
                chatId: "missing",
                place: botPlace,
                parentChatId: null,
                status: "waiting",
              },
            ],
            true,
          ),
        ),
        chats,
      ),
    ).toBeNull();
    expect(
      chosenWords(
        press(
          ["worker"],
          choicesAnswer(
            "m1",
            [
              {
                chatId: "worker",
                place: workerPlace,
                parentChatId: "other",
                status: "waiting",
              },
            ],
            true,
          ),
        ),
        chatsOf([
          chat("parent", { role: { kind: "bot" } }),
          chat("worker", {
            parentChatId: "parent",
            role: { kind: "agent" },
          }),
        ]),
      ),
    ).toBeNull();
  });
});

describe("keptWords", () => {
  it.each([
    [0, false, null],
    [1, false, "Your change is applied at the end."],
    [3, false, "Your 3 changes are applied at the end."],
    [1, true, "Your change is kept."],
    [3, true, "Your 3 changes are kept."],
  ] as const)(
    "counts %i kept choices (failure: %s)",
    (count, failed, expected) => {
      expect(
        keptWords(
          {
            chats: chatsOf([]),
            task: {
              notChosen: new Map(),
              newest: {
                kind: "choices",
                mark: "m1",
                open: true,
                refused: [],
                choices: Array.from({ length: count }, (_, index) => ({
                  chatId: String(index),
                  place: botPlace,
                  parentChatId: null,
                  status: "waiting" as const,
                })),
              },
            },
          },
          failed,
        ),
      ).toBe(expected);
    },
  );

  it("does not count a refusal that stayed where it was refused", () => {
    const place = { kind: "agent", botChatId: "other" } as const;
    expect(
      keptWords(
        {
          chats,
          task: {
            notChosen: new Map([
              [
                "worker",
                {
                  cause: { reason: "bot-archived", connections: [] },
                  wanted: place,
                  stood: place,
                },
              ],
            ]),
            newest: {
              kind: "choices",
              mark: "m1",
              open: true,
              refused: [],
              choices: [
                {
                  chatId: "worker",
                  place,
                  parentChatId: "other",
                  status: "waiting",
                },
              ],
            },
          },
        },
        false,
      ),
    ).toBeNull();
  });

  it("keeps a choice when its refused press stood somewhere else", () => {
    const wanted = { kind: "agent", botChatId: "other" } as const;
    expect(
      keptWords(
        {
          chats,
          task: {
            notChosen: new Map([
              [
                "worker",
                {
                  cause: { reason: "bot-archived", connections: [] },
                  wanted,
                  stood: botPlace,
                },
              ],
            ]),
            newest: {
              kind: "choices",
              mark: "m1",
              open: true,
              refused: [],
              choices: [
                {
                  chatId: "worker",
                  place: botPlace,
                  parentChatId: null,
                  status: "waiting",
                },
              ],
            },
          },
        },
        false,
      ),
    ).toBe("Your change is applied at the end.");
  });

  it("counts the same choice after another device makes it", () => {
    expect(
      keptWords(
        {
          chats,
          task: {
            notChosen: new Map([
              [
                "worker",
                {
                  cause: { reason: "bot-archived", connections: [] },
                  wanted: workerPlace,
                  stood: botPlace,
                },
              ],
            ]),
            newest: {
              kind: "choices",
              mark: "m2",
              open: true,
              refused: [],
              choices: [
                {
                  chatId: "worker",
                  place: workerPlace,
                  parentChatId: "other",
                  status: "waiting",
                },
              ],
            },
          },
        },
        false,
      ),
    ).toBe("Your change is applied at the end.");
  });

  it("returns null before chats are drawn", () => {
    expect(
      keptWords(
        {
          chats: null,
          task: {
            notChosen: new Map(),
            newest: {
              kind: "choices",
              mark: "m1",
              open: true,
              refused: [],
              choices: [
                {
                  chatId: "a",
                  place: botPlace,
                  parentChatId: null,
                  status: "waiting",
                },
              ],
            },
          },
        },
        false,
      ),
    ).toBeNull();
  });
});
