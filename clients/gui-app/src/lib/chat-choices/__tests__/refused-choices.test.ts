import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatChoicePlace } from "@traycer/protocol/host/epic/chat-choices";
import { chooseChats, undoLastPress } from "@/lib/chat-choices/choose-chats";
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
  choiceComputer,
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
  it("leaves refused choices out of retry and Undo", async () => {
    const rig = makeRig("refused-dead-end-undo");
    const workerB: ChatChoicePlace = { kind: "agent", botChatId: "b" };
    const chats = chatsOf([
      chat("a1", { role: null }),
      chat("a2", { role: null }),
      chat("b", { role: BOT, archived: true }),
      chat("c", { role: null }),
    ]);
    const computer = choiceComputer({
      mark: "m0",
      open: true,
      choices: [
        { chatId: "a1", place: workerB, parentChatId: "b", status: "waiting" },
        { chatId: "a2", place: workerB, parentChatId: "b", status: "waiting" },
      ],
    });
    seed(rig.way.epicId, [
      ["a1", workerB],
      ["a2", workerB],
    ]);
    rig.connect();
    computer.refuseNext([
      { chatId: "a1", reason: "bot-archived" },
      { chatId: "a2", reason: "bot-archived" },
    ]);
    const first = chooseChats(rig.way, chats, ["c"], BOT);
    await rig.next();
    computer.answer(rig, 0);
    computer.serve(rig);
    await first;
    expect(rig.requests).toHaveLength(1);
    expect(state(rig.way.epicId).notChosen.get("a1")?.cause.reason).toBe(
      "bot-archived",
    );
    expect(state(rig.way.epicId).notChosen.get("a2")?.cause.reason).toBe(
      "bot-archived",
    );
    expect(state(rig.way.epicId).notChosen.get("c")?.cause.reason).toBe(
      "other-refused",
    );
    expect(state(rig.way.epicId).last).toBeNull();
    expect(state(rig.way.epicId).newest).toEqual(
      choicesRefusalAnswer(
        "m0",
        [
          {
            chatId: "a1",
            place: workerB,
            parentChatId: "b",
            status: "waiting",
          },
          {
            chatId: "a2",
            place: workerB,
            parentChatId: "b",
            status: "waiting",
          },
        ],
        true,
        [
          { chatId: "a1", reason: "bot-archived", connections: [] },
          { chatId: "a2", reason: "bot-archived", connections: [] },
        ],
      ),
    );
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rig.requests).toHaveLength(1);

    const retry = chooseChats(rig.way, chats, ["c"], BOT);
    await retry;
    expect(rig.requests[1]?.choices).toEqual([{ chatId: "c", place: BOT }]);
    expect(rig.requests[1]?.mark).toBe(rig.requests[0]?.mark);
    expect(state(rig.way.epicId).last?.before).toEqual(new Map());
    const undo = undoLastPress(rig.way, chats);
    await undo;
    expect(rig.requests[2]?.choices).toEqual([]);
    expect(state(rig.way.epicId).last).toBeNull();
  });

  it("takes back one refused choice and leaves out the other refused one", async () => {
    const rig = makeRig("refused-dead-end-takeback");
    const workerB: ChatChoicePlace = { kind: "agent", botChatId: "b" };
    const chats = chatsOf([
      chat("a1", { role: null }),
      chat("a2", { role: null }),
      chat("b", { role: BOT, archived: true }),
      chat("c", { role: null }),
    ]);
    const computer = choiceComputer({
      mark: "m0",
      open: true,
      choices: [
        { chatId: "a1", place: workerB, parentChatId: "b", status: "waiting" },
        { chatId: "a2", place: workerB, parentChatId: "b", status: "waiting" },
      ],
    });
    seed(rig.way.epicId, [
      ["a1", workerB],
      ["a2", workerB],
    ]);
    rig.connect();
    computer.refuseNext([
      { chatId: "a1", reason: "bot-archived" },
      { chatId: "a2", reason: "bot-archived" },
    ]);
    const press = chooseChats(rig.way, chats, ["c"], BOT);
    await rig.next();
    computer.answer(rig, 0);
    await press;
    const takeBack = chooseChats(rig.way, chats, ["a1"], null);
    await rig.next();
    expect(rig.requests[1]?.choices).toEqual([]);
    computer.answer(rig, 1);
    await takeBack;
    expect(state(rig.way.epicId).newest).toEqual(answerFrom("m1", [], true));
    expect(state(rig.way.epicId).notChosen.has("a1")).toBe(false);
  });

  it("says other refused when one chat of the same press is refused", async () => {
    const rig = makeRig("refused-same-press");
    const computer = choiceComputer({ mark: "m0", open: true, choices: [] });
    const chats = chatsOf([
      chat("c", { role: null }),
      chat("d", { role: null }),
    ]);
    seed(rig.way.epicId, []);
    rig.connect();
    computer.refuseNext([{ chatId: "d", reason: "computer-refused" }]);
    const first = chooseChats(rig.way, chats, ["c", "d"], BOT);
    await rig.next();
    computer.answer(rig, 0);
    await first;
    expect(rig.requests).toHaveLength(1);
    expect(state(rig.way.epicId).newest).toEqual(
      choicesRefusalAnswer("m0", [], true, [
        { chatId: "d", reason: "computer-refused", connections: [] },
      ]),
    );
    expect(state(rig.way.epicId).notChosen.get("d")?.cause.reason).toBe(
      "computer-refused",
    );
    expect(state(rig.way.epicId).notChosen.get("c")?.cause.reason).toBe(
      "other-refused",
    );
    expect(state(rig.way.epicId).last).toBeNull();
    const retry = chooseChats(rig.way, chats, ["c", "d"], BOT);
    await rig.next();
    computer.answer(rig, 1);
    await retry;
    expect(rig.requests[1]?.choices).toHaveLength(2);
    expect(rig.requests[1]?.mark).toBe(rig.requests[0]?.mark);
    expect(state(rig.way.epicId).last?.chatIds).toEqual(["c", "d"]);
  });

  it("keeps the last kept press when a later press is refused whole", async () => {
    const rig = makeRig("refused-all");
    seed(rig.way.epicId, []);
    rig.connect();
    const first = chooseChats(rig.way, CHATS, ["a"], BOT);
    await rig.next();
    const firstKept = answerFrom("m1", [["a", BOT]], true);
    rig.respond(0, firstKept);
    await first;
    const press = chooseChats(rig.way, CHATS, ["b"], BOT);
    await rig.next();
    rig.respond(
      1,
      choicesRefusalAnswer(
        "m1",
        [{ chatId: "a", place: BOT, parentChatId: null, status: "waiting" }],
        true,
        [{ chatId: "b", reason: "no-b", connections: [] }],
      ),
    );
    await press;
    expect(rig.requests).toHaveLength(2);
    expect(state(rig.way.epicId).last?.chatIds).toEqual(["a"]);
    expect(state(rig.way.epicId).last?.made).toEqual(firstKept);
    expect(state(rig.way.epicId).notChosen.get("b")?.cause.reason).toBe("no-b");
    const undo = undoLastPress(rig.way, CHATS);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m1",
      choices: [],
    });
    rig.respond(2, answerFrom("m2", [], true));
    await undo;
    expect(state(rig.way.epicId).last).toBeNull();
  });
});
