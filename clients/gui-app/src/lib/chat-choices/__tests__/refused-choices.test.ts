import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatChoicePlace } from "@traycer/protocol/host/epic/chat-choices";
import { chooseChats } from "@/lib/chat-choices/choose-chats";
import {
  changeTaskChoices,
  readTaskChoices,
  taskChoicesKey,
} from "@/lib/chat-choices/chat-choices-store";
import {
  answerFrom,
  chat,
  chatsOf,
  choicesRefusalAnswer,
  HOST_ID,
  makeRig,
  PERSON_ID,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";

const BOT: ChatChoicePlace = { kind: "bot" };
const CHATS = chatsOf([
  chat("a", { role: null }),
  chat("b", { role: null }),
  chat("c", { role: null }),
]);

function seed(
  epicId: string,
  choices: readonly (readonly [string, ChatChoicePlace])[],
): void {
  changeTaskChoices(taskChoicesKey(PERSON_ID, epicId, HOST_ID), () => ({
    newest: answerFrom("m0", choices, true),
  }));
}

function state(epicId: string) {
  return readTaskChoices(taskChoicesKey(PERSON_ID, epicId, HOST_ID));
}

afterEach(() => vi.useRealTimers());

describe("refused choices", () => {
  it("retries without an earlier refused choice and keeps the new choice", async () => {
    const rig = makeRig("refused-earlier-choice");
    seed(rig.way.epicId, [["a", BOT]]);
    rig.connect();
    const press = chooseChats(rig.way, CHATS, ["b"], BOT);
    const first = await rig.next();
    expect(first.request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m0",
      choices: [
        { chatId: "a", place: BOT },
        { chatId: "b", place: BOT },
      ],
    });
    rig.respond(
      0,
      choicesRefusalAnswer("m0", [], true, [
        { chatId: "a", reason: "archived", connections: [] },
      ]),
    );
    const second = await rig.next();
    expect(second.request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m0",
      choices: [{ chatId: "b", place: BOT }],
    });
    rig.respond(1, answerFrom("m1", [["b", BOT]], true));
    await press;
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      "archived",
    );
    expect(state(rig.way.epicId).last?.chatIds).toEqual(["b"]);
  });

  it("retries a refusal for an unsent chat after five seconds, not immediately", async () => {
    const rig = makeRig("refused-unsent-chat");
    seed(rig.way.epicId, []);
    rig.connect();
    vi.useFakeTimers();
    const press = chooseChats(rig.way, CHATS, ["a"], BOT);
    await rig.next();
    rig.respond(
      0,
      choicesRefusalAnswer("m0", [], true, [
        { chatId: "b", reason: "not-a-bot", connections: [] },
      ]),
    );
    await vi.advanceTimersByTimeAsync(4_999);
    expect(rig.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    const retry = await rig.next();
    expect(retry.request).toEqual(rig.requests[0]);
    rig.respond(1, answerFrom("m1", [["a", BOT]], true));
    await press;
  });

  it("drops an earlier bot and the choice that depended on it before saving the new choice", async () => {
    const rig = makeRig("refused-dependent-choices");
    const worker: ChatChoicePlace = { kind: "agent", botChatId: "a" };
    seed(rig.way.epicId, [
      ["a", BOT],
      ["b", worker],
    ]);
    rig.connect();
    const press = chooseChats(rig.way, CHATS, ["c"], BOT);
    await rig.next();
    rig.respond(
      0,
      choicesRefusalAnswer("m0", [], true, [
        { chatId: "a", reason: "a-refused", connections: [] },
      ]),
    );
    await rig.next();
    rig.respond(
      1,
      choicesRefusalAnswer("m0", [], true, [
        { chatId: "b", reason: "b-refused", connections: [] },
      ]),
    );
    const last = await rig.next();
    expect(last.request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m0",
      choices: [{ chatId: "c", place: BOT }],
    });
    rig.respond(2, answerFrom("m1", [["c", BOT]], true));
    await press;
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      "a-refused",
    );
    expect(state(rig.way.epicId).notChosen.get("b")?.cause.reason).toBe(
      "b-refused",
    );
    expect(state(rig.way.epicId).last?.chatIds).toEqual(["c"]);
  });

  it("keeps last unchanged when every choice in a press is refused", async () => {
    const rig = makeRig("refused-all");
    seed(rig.way.epicId, []);
    rig.connect();
    const press = chooseChats(rig.way, CHATS, ["a", "b"], BOT);
    await rig.next();
    rig.respond(
      0,
      choicesRefusalAnswer("m0", [], true, [
        { chatId: "a", reason: "no-a", connections: [] },
        { chatId: "b", reason: "no-b", connections: [] },
      ]),
    );
    await press;
    expect(rig.requests).toHaveLength(1);
    expect(state(rig.way.epicId).last).toBeNull();
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe("no-a");
    expect(state(rig.way.epicId).notChosen.get("b")?.cause.reason).toBe("no-b");
  });
});
