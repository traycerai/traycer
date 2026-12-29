import { describe, expect, it } from "vitest";
import type { ChatChoicesResponse } from "@traycer/protocol/host/epic/chat-choices";
import {
  chat,
  chatsOf,
  choicesAnswer,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";
import { choosingMoment } from "@/lib/chat-choices/choosing-moment";
import type { ChoosingMoment } from "@/lib/chat-choices/choosing-moment";
import type { WaitingChats } from "@/lib/chat-choices/chat-places";

const bot = chat("bot", { role: { kind: "bot" }, canChoose: true });
const worker = chat("worker", { role: { kind: "agent" }, parentChatId: "bot" });
const grey = chat("grey", { role: null });
const answer = (open: boolean): ChatChoicesResponse =>
  choicesAnswer("m1", [], open);
const ordinary = chatsOf([bot, worker, grey]);

type Scenario = {
  keepsChoices: boolean;
  answer: ChatChoicesResponse | null;
  chats: WaitingChats | "none" | null;
};
function scenario(input: Partial<Scenario>): Scenario {
  return {
    keepsChoices: input.keepsChoices ?? true,
    answer: input.answer === undefined ? answer(true) : input.answer,
    chats: input.chats === undefined ? ordinary : input.chats,
  };
}

describe("choosingMoment", () => {
  it.each([
    ["computer without the method", { keepsChoices: false }, "when-done"],
    [
      "answer none",
      { answer: { kind: "none" } as ChatChoicesResponse },
      "when-done",
    ],
    ["chats none", { chats: "none" }, "when-done"],
    ["chats not answered", { chats: null }, "in-a-moment"],
    [
      "no chat is changeable",
      { chats: chatsOf([chat("fixed", { canChoose: false })]) },
      "nothing",
    ],
    ["one bot alone", { chats: chatsOf([bot]) }, "nothing"],
    ["one bot and a grey chat", { chats: chatsOf([bot, grey]) }, "now"],
    ["choices answer not arrived", { answer: null }, "in-a-moment"],
    ["answer closed", { answer: answer(false) }, "in-a-moment"],
    [
      "every role unknown and all changeable",
      { chats: chatsOf([chat("a", {}), chat("b", {})]) },
      "in-a-moment",
    ],
    [
      "every role unknown and none changeable",
      { chats: chatsOf([chat("a", { canChoose: false })]) },
      "nothing",
    ],
    ["ordinary list", {}, "now"],
    [
      "none takes precedence over no changeable chat",
      {
        answer: { kind: "none" } as ChatChoicesResponse,
        chats: chatsOf([chat("a", { canChoose: false })]),
      },
      "when-done",
    ],
  ] as const)("returns the right moment for %s", (_label, input, expected) => {
    expect(choosingMoment(scenario(input))).toBe(
      expected satisfies ChoosingMoment,
    );
  });
});
