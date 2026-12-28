import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatChoicePlace } from "@traycer/protocol/host/epic/chat-choices";
import { chooseChats, undoLastPress } from "@/lib/chat-choices/choose-chats";
import {
  changeTaskChoices,
  NO_ANSWER,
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
      choicesRefusalAnswer(
        "m0",
        [{ chatId: "a", place: BOT, parentChatId: null, status: "waiting" }],
        true,
        [{ chatId: "a", reason: "archived", connections: [] }],
      ),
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

  it("ends without looping when a refusal names no submitted chat", async () => {
    const rig = makeRig("refused-unsubmitted-chat");
    seed(rig.way.epicId, []);
    rig.connect();
    const press = chooseChats(rig.way, CHATS, ["a"], BOT);
    await rig.next();
    rig.respond(
      0,
      choicesRefusalAnswer("m0", [], true, [
        { chatId: "b", reason: "not-a-bot", connections: [] },
      ]),
    );
    await press;
    expect(rig.requests).toHaveLength(1);
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      NO_ANSWER,
    );
  });

  it("restores a refused chat's earlier place in the next save", async () => {
    const rig = makeRig("refused-restores-old-place");
    const workerB: ChatChoicePlace = { kind: "agent", botChatId: "b" };
    seed(rig.way.epicId, [["a", workerB]]);
    rig.connect();
    const press = chooseChats(rig.way, CHATS, ["a", "c"], BOT);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m0",
      choices: [
        { chatId: "a", place: BOT },
        { chatId: "c", place: BOT },
      ],
    });
    rig.respond(
      0,
      choicesRefusalAnswer(
        "m0",
        [
          {
            chatId: "a",
            place: workerB,
            parentChatId: "b",
            status: "waiting",
          },
        ],
        true,
        [{ chatId: "a", reason: "not-a-bot", connections: [] }],
      ),
    );
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m0",
      choices: [
        { chatId: "a", place: workerB },
        { chatId: "c", place: BOT },
      ],
    });
    const kept = answerFrom(
      "m1",
      [
        ["a", workerB],
        ["c", BOT],
      ],
      true,
    );
    rig.respond(1, kept);
    await press;
    expect(state(rig.way.epicId).newest).toEqual(kept);
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      "not-a-bot",
    );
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
      choicesRefusalAnswer(
        "m0",
        [
          { chatId: "a", place: BOT, parentChatId: null, status: "waiting" },
          {
            chatId: "b",
            place: worker,
            parentChatId: "a",
            status: "waiting",
          },
        ],
        true,
        [{ chatId: "a", reason: "a-refused", connections: [] }],
      ),
    );
    await rig.next();
    rig.respond(
      1,
      choicesRefusalAnswer(
        "m0",
        [
          { chatId: "a", place: BOT, parentChatId: null, status: "waiting" },
          {
            chatId: "b",
            place: worker,
            parentChatId: "a",
            status: "waiting",
          },
        ],
        true,
        [{ chatId: "b", reason: "b-refused", connections: [] }],
      ),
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
    const undo = undoLastPress(rig.way);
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

  it("keeps a refusal's reason when the remaining save times out", async () => {
    const rig = makeRig("refusal-reason-timeout");
    seed(rig.way.epicId, []);
    rig.connect();
    vi.useFakeTimers();
    const press = chooseChats(rig.way, CHATS, ["a", "b"], BOT);
    await rig.next();
    rig.respond(
      0,
      choicesRefusalAnswer("m0", [], true, [
        { chatId: "a", reason: "computer-refused", connections: [] },
      ]),
    );
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m0",
      choices: [{ chatId: "b", place: BOT }],
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await press;
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      "computer-refused",
    );
    expect(state(rig.way.epicId).notChosen.get("b")?.cause.reason).toBe(
      NO_ANSWER,
    );
  });
});
