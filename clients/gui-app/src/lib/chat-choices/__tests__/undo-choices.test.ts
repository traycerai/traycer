import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatChoicePlace } from "@traycer/protocol/host/epic/chat-choices";
import {
  chooseChats,
  followChatChoices,
  undoLastPress,
} from "@/lib/chat-choices/choose-chats";
import {
  changeTaskChoices,
  pressToUndo,
  readTaskChoices,
  taskChoicesKey,
} from "@/lib/chat-choices/chat-choices-store";
import {
  answerFrom,
  chat,
  chatsOf,
  choiceComputer,
  choicesAnswer,
  choicesRefusalAnswer,
  type ChatChoicesRig,
  HOST_ID,
  makeRig,
  PERSON_ID,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";

const BOT: ChatChoicePlace = { kind: "bot" };
const AGENT_B: ChatChoicePlace = { kind: "agent", botChatId: "b" };
const THREAD_A: ChatChoicePlace = { kind: "thread", botChatId: "a" };
const CHATS = chatsOf([
  chat("a", { role: null }),
  chat("b", { role: null }),
  chat("c", { role: null }),
]);
const THREAD_X: ChatChoicePlace = { kind: "thread", botChatId: "x" };
const WORKER_X: ChatChoicePlace = { kind: "agent", botChatId: "x" };
const WORKER_Z: ChatChoicePlace = { kind: "agent", botChatId: "z" };
const WORKER_Q: ChatChoicePlace = { kind: "agent", botChatId: "q" };

function task(rig: ChatChoicesRig) {
  return readTaskChoices(taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID));
}

function seed(rig: ChatChoicesRig): void {
  changeTaskChoices(taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID), () => ({
    newest: answerFrom("m0", [], true),
  }));
}

async function keepA(rig: ChatChoicesRig): Promise<void> {
  seed(rig);
  rig.connect();
  const press = chooseChats(rig.way, CHATS, ["a"], BOT);
  await rig.next();
  rig.respond(0, answerFrom("m1", [["a", BOT]], true));
  await press;
}

afterEach(() => vi.useRealTimers());

describe("undoing a choice press", () => {
  it("Undo brings back an earlier place that was refused later as a new wish", async () => {
    const rig = makeRig("undo-refusal-stays-list");
    const workerB: ChatChoicePlace = { kind: "agent", botChatId: "b" };
    const chats = chatsOf([
      chat("x", { role: BOT }),
      chat("b", { role: BOT }),
      chat("c", { role: null }),
    ]);
    const computer = choiceComputer({
      mark: "m0",
      open: true,
      choices: [
        { chatId: "x", place: workerB, parentChatId: "b", status: "waiting" },
        { chatId: "c", place: BOT, parentChatId: null, status: "waiting" },
      ],
    });
    changeTaskChoices(
      taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID),
      () => ({
        newest: answerFrom(
          "m0",
          [
            ["x", workerB],
            ["c", BOT],
          ],
          true,
        ),
      }),
    );
    rig.connect();
    const makeBot = chooseChats(rig.way, chats, ["x"], BOT);
    await rig.next();
    computer.answer(rig, 0);
    await makeBot;
    computer.refuseNext([{ chatId: "x", reason: "computer-refused" }]);
    const restoreWorker = chooseChats(rig.way, chats, ["x"], workerB);
    await rig.next();
    computer.answer(rig, 1);
    await restoreWorker;
    expect(task(rig).notChosen.get("x")?.cause.reason).toBe("computer-refused");
    expect(task(rig).notChosen.get("x")?.wanted).toEqual(workerB);
    expect(task(rig).notChosen.get("x")?.stood).toBeNull();
    const undo = undoLastPress(rig.way, chats);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m1",
      choices: [
        { chatId: "x", place: workerB },
        { chatId: "c", place: BOT },
      ],
    });
    computer.answer(rig, 2);
    await undo;
    expect(task(rig).newest).toEqual(
      answerFrom(
        "m2",
        [
          ["x", workerB],
          ["c", BOT],
        ],
        true,
      ),
    );
    expect(task(rig).last).toBeNull();
  });

  it("keeps Undo over none and the same open list", async () => {
    const rig = makeRig("undo-over-none");
    await keepA(rig);
    const kept = answerFrom("m1", [["a", BOT]], true);
    let stop = followChatChoices(rig.way, false);
    await rig.next();
    rig.respond(1, { kind: "none", reason: "not-kept" });
    await vi.waitFor(() => expect(task(rig).newest?.kind).toBe("none"));
    expect(task(rig).last?.chatIds).toEqual(["a"]);
    stop();
    stop = followChatChoices(rig.way, false);
    await rig.next();
    rig.respond(2, kept);
    await vi.waitFor(() => expect(task(rig).newest).toEqual(kept));
    stop();
    expect(pressToUndo(task(rig))?.chatIds).toEqual(["a"]);
  });

  it("clears Undo when another device adds a choice", async () => {
    const rig = makeRig("undo-third-chat");
    await keepA(rig);
    const follow = followChatChoices(rig.way, false);
    await vi.waitFor(() => expect(rig.pending).toHaveLength(2), {
      timeout: 1_000,
    });
    await rig.next();
    rig.respond(
      1,
      answerFrom(
        "m2",
        [
          ["a", BOT],
          ["c", BOT],
        ],
        true,
      ),
    );
    await vi.waitFor(() => {
      const newest = task(rig).newest;
      expect(newest?.kind === "choices" ? newest.mark : null).toBe("m2");
    });
    follow();
    expect(task(rig).newest).toEqual(
      answerFrom(
        "m2",
        [
          ["a", BOT],
          ["c", BOT],
        ],
        true,
      ),
    );
    expect(task(rig).last).toBeNull();
    await undoLastPress(rig.way, CHATS);
    expect(rig.requests).toHaveLength(2);
    expect(task(rig).last).toBeNull();
  });

  it("clears undo when another device changed a chat from the press", async () => {
    const rig = makeRig("undo-own-chat-conflict");
    await keepA(rig);
    const follow = followChatChoices(rig.way, false);
    await rig.next();
    rig.respond(
      1,
      answerFrom("m2", [["a", { kind: "thread", botChatId: "b" }]], true),
    );
    await vi.waitFor(() => {
      const newest = task(rig).newest;
      expect(newest?.kind === "choices" ? newest.mark : null).toBe("m2");
    });
    follow();
    expect(task(rig).last).toBeNull();
    expect(pressToUndo(task(rig))).toBeNull();
    await undoLastPress(rig.way, CHATS);
    expect(rig.requests).toHaveLength(2);
  });

  it("ends a timed out undo without a word and leaves the press undoable", async () => {
    const rig = makeRig("undo-timeout");
    await keepA(rig);
    vi.useFakeTimers();
    const undo = undoLastPress(rig.way, CHATS);
    await rig.next();
    await vi.advanceTimersByTimeAsync(30_000);
    await undo;
    expect(task(rig).notChosen.has("a")).toBe(false);
    expect(pressToUndo(task(rig))).not.toBeNull();
  });

  it("records the computer's reason when it refuses undo", async () => {
    const rig = makeRig("undo-refused");
    seed(rig);
    changeTaskChoices(
      taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID),
      () => ({
        newest: answerFrom("m0", [["a", AGENT_B]], true),
      }),
    );
    rig.connect();
    const first = chooseChats(rig.way, CHATS, ["a"], BOT);
    await rig.next();
    rig.respond(0, answerFrom("m1", [["a", BOT]], true));
    await first;
    const undo = undoLastPress(rig.way, CHATS);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m1",
      choices: [{ chatId: "a", place: AGENT_B }],
    });
    rig.respond(
      1,
      choicesRefusalAnswer(
        "m1",
        [{ chatId: "a", place: BOT, parentChatId: null, status: "waiting" }],
        true,
        [{ chatId: "a", reason: "undo-rejected", connections: [] }],
      ),
    );
    await undo;
    expect(task(rig).notChosen.get("a")?.cause.reason).toBe("undo-rejected");
  });

  it("clears undo after taking one choice back while another remains", async () => {
    const rig = makeRig("undo-takeback-with-choice-left");
    await keepA(rig);
    const follow = followChatChoices(rig.way, false);
    await rig.next();
    rig.respond(
      1,
      answerFrom(
        "m2",
        [
          ["a", BOT],
          ["c", BOT],
        ],
        true,
      ),
    );
    await vi.waitFor(() =>
      expect(task(rig).newest).toEqual(
        answerFrom(
          "m2",
          [
            ["a", BOT],
            ["c", BOT],
          ],
          true,
        ),
      ),
    );
    follow();

    const takeBack = chooseChats(rig.way, CHATS, ["a"], null);
    expect(pressToUndo(task(rig))).toBeNull();
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m2",
      choices: [{ chatId: "c", place: BOT }],
    });
    rig.respond(2, answerFrom("m3", [["c", BOT]], true));
    await takeBack;
    expect(task(rig).last).toBeNull();
    await undoLastPress(rig.way, CHATS);
    expect(rig.requests).toHaveLength(3);
  });

  it("does not make a successful Undo itself undoable", async () => {
    const rig = makeRig("undo-of-replacement");
    seed(rig);
    changeTaskChoices(
      taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID),
      () => ({
        newest: answerFrom(
          "m0",
          [["a", { kind: "thread", botChatId: "b" }]],
          true,
        ),
      }),
    );
    rig.connect();
    const replace = chooseChats(rig.way, CHATS, ["a"], BOT);
    await rig.next();
    rig.respond(0, answerFrom("m1", [["a", BOT]], true));
    await replace;
    const undo = undoLastPress(rig.way, CHATS);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m1",
      choices: [{ chatId: "a", place: { kind: "thread", botChatId: "b" } }],
    });
    rig.respond(
      1,
      answerFrom("m2", [["a", { kind: "thread", botChatId: "b" }]], true),
    );
    await undo;
    expect(task(rig).last).toBeNull();
    expect(pressToUndo(task(rig))).toBeNull();
    await undoLastPress(rig.way, CHATS);
    expect(rig.requests).toHaveLength(2);
  });

  it("has no Undo when the old place was the last choice", async () => {
    const rig = makeRig("undo-suggested-worker-alone");
    changeTaskChoices(
      taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID),
      () => ({ newest: answerFrom("m0", [["x", WORKER_Z]], true) }),
    );
    const chats = chatsOf([
      chat("x", { role: BOT }),
      chat("z", { role: BOT }),
      chat("c", { role: null }),
    ]);
    rig.connect();
    const press = chooseChats(rig.way, chats, ["x"], BOT);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m0",
      choices: [],
    });
    rig.respond(0, answerFrom("m1", [], true));
    await press;
    expect(task(rig).last).toBeNull();
    expect(pressToUndo(task(rig))).toBeNull();
  });

  it("restores the saved worker choice literally on Undo", async () => {
    const rig = makeRig("undo-literal-worker-choice");
    const chats = chatsOf([
      chat("x", { role: BOT }),
      chat("w", { parentChatId: "x", role: { kind: "agent" } }),
      chat("c", { parentChatId: "w", role: { kind: "agent" } }),
    ]);
    changeTaskChoices(
      taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID),
      () => ({
        newest: choicesAnswer(
          "m0",
          [
            {
              chatId: "c",
              place: WORKER_X,
              parentChatId: "w",
              status: "waiting",
            },
          ],
          true,
        ),
      }),
    );
    rig.connect();

    const makeCBot = chooseChats(rig.way, chats, ["c"], BOT);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m0",
      choices: [{ chatId: "c", place: BOT }],
    });
    rig.respond(0, answerFrom("m1", [["c", BOT]], true));
    await makeCBot;

    const undo = undoLastPress(rig.way, chats);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m1",
      choices: [{ chatId: "c", place: WORKER_X }],
    });
    const restored = choicesAnswer(
      "m2",
      [
        {
          chatId: "c",
          place: WORKER_X,
          parentChatId: "w",
          status: "waiting",
        },
      ],
      true,
    );
    rig.respond(1, restored);
    await undo;
    expect(task(rig).newest).toEqual(restored);
  });

  it("does not restore a worker choice after another device changed the list", async () => {
    const rig = makeRig("undo-literal-conflict");
    const chats = chatsOf([
      chat("x", { role: BOT }),
      chat("w", { parentChatId: "x", role: { kind: "agent" } }),
      chat("c", { parentChatId: "w", role: { kind: "agent" } }),
      chat("q", { role: BOT }),
    ]);
    seed(rig);
    rig.connect();
    const makeWBot = chooseChats(rig.way, chats, ["w"], BOT);
    await rig.next();
    rig.respond(0, answerFrom("m1", [["w", BOT]], true));
    await makeWBot;
    const putCUnderX = chooseChats(rig.way, chats, ["c"], WORKER_X);
    await rig.next();
    rig.respond(
      1,
      answerFrom(
        "m2",
        [
          ["w", BOT],
          ["c", WORKER_X],
        ],
        true,
      ),
    );
    await putCUnderX;
    const returnW = chooseChats(rig.way, chats, ["w"], WORKER_X);
    await rig.next();
    rig.respond(2, answerFrom("m3", [["c", WORKER_X]], true));
    await returnW;
    const makeCBot = chooseChats(rig.way, chats, ["c"], BOT);
    await rig.next();
    rig.respond(3, answerFrom("m4", [["c", BOT]], true));
    await makeCBot;

    const stop = followChatChoices(rig.way, false);
    await rig.next();
    const otherDevice = answerFrom("m5", [["c", WORKER_Q]], true);
    rig.respond(4, otherDevice);
    await vi.waitFor(() => expect(task(rig).newest).toEqual(otherDevice));
    stop();
    expect(task(rig).last).toBeNull();
    await undoLastPress(rig.way, CHATS);
    expect(rig.requests).toHaveLength(5);
    expect(task(rig).newest).toEqual(otherDevice);
    expect(task(rig).last).toBeNull();
  });

  it("drops Undo on the first changed list even when a later list matches again", async () => {
    const rig = makeRig("undo-changed-back");
    await keepA(rig);
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    const changed = answerFrom(
      "m2",
      [["a", { kind: "thread", botChatId: "q" }]],
      true,
    );
    rig.respond(1, changed);
    await vi.waitFor(() => expect(task(rig).newest).toEqual(changed));
    expect(task(rig).last).toBeNull();
    stop();
    const followAgain = followChatChoices(rig.way, false);
    await rig.next();
    const back = answerFrom("m3", [["a", BOT]], true);
    rig.respond(2, back);
    await vi.waitFor(() => expect(task(rig).newest).toEqual(back));
    followAgain();
    await undoLastPress(rig.way, CHATS);
    expect(rig.requests).toHaveLength(3);
    expect(task(rig).newest).toEqual(back);
  });

  it("drops Undo when a later mark repeats the kept choices", async () => {
    const rig = makeRig("undo-same-list-new-mark");
    await keepA(rig);
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    const sameChoices = answerFrom("m3", [["a", BOT]], true);
    rig.respond(1, sameChoices);
    await vi.waitFor(() => expect(task(rig).newest).toEqual(sameChoices));
    stop();
    expect(task(rig).last).toBeNull();
    await undoLastPress(rig.way, CHATS);
    expect(rig.requests).toHaveLength(2);
  });

  it("ends Undo when a closed list has different choices", async () => {
    const rig = makeRig("undo-closed-different-list");
    await keepA(rig);
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    const closed = answerFrom("closed-different", [["b", BOT]], false);
    rig.respond(1, closed);
    await vi.waitFor(() => expect(task(rig).newest).toEqual(closed));
    stop();
    expect(task(rig).last).toBeNull();
    expect(pressToUndo(task(rig))).toBeNull();
  });

  it("keeps both choices when Undo follows a later thread", async () => {
    const rig = makeRig("undo-later-thread");
    const chats = chatsOf([
      chat("a", { role: null }),
      chat("t", { role: null }),
    ]);
    const initial = answerFrom("m0", [], true);
    changeTaskChoices(
      taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID),
      () => ({ newest: initial }),
    );
    rig.connect();
    const makeBot = chooseChats(rig.way, chats, ["a"], BOT);
    await rig.next();
    rig.respond(0, answerFrom("m1", [["a", BOT]], true));
    await makeBot;
    const stop = followChatChoices(rig.way, false);
    await vi.waitFor(() => expect(rig.pending).toHaveLength(2), {
      timeout: 1_000,
    });
    await rig.next();
    const otherDevice = answerFrom(
      "m2",
      [
        ["a", BOT],
        ["t", THREAD_A],
      ],
      true,
    );
    rig.respond(1, otherDevice);
    await vi.waitFor(() => expect(task(rig).newest).toEqual(otherDevice));
    stop();
    expect(task(rig).last).toBeNull();
    await undoLastPress(rig.way, chats);
    expect(rig.requests).toHaveLength(2);
    expect(task(rig).last).toBeNull();
  });

  it("undoes going back to the old place while another choice is left", async () => {
    const rig = makeRig("undo-suggested-worker-with-other-choice");
    changeTaskChoices(
      taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID),
      () => ({
        newest: answerFrom(
          "m0",
          [
            ["x", WORKER_Z],
            ["c", BOT],
          ],
          true,
        ),
      }),
    );
    const chats = chatsOf([
      chat("x", { role: BOT }),
      chat("z", { role: BOT }),
      chat("c", { role: null }),
    ]);
    rig.connect();
    const press = chooseChats(rig.way, chats, ["x"], BOT);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m0",
      choices: [{ chatId: "c", place: BOT }],
    });
    rig.respond(0, answerFrom("m1", [["c", BOT]], true));
    await press;
    expect(task(rig).last?.chatIds).toEqual(["x"]);

    const undo = undoLastPress(rig.way, CHATS);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m1",
      choices: [
        { chatId: "x", place: WORKER_Z },
        { chatId: "c", place: BOT },
      ],
    });
    rig.respond(
      1,
      answerFrom(
        "m2",
        [
          ["x", WORKER_Z],
          ["c", BOT],
        ],
        true,
      ),
    );
    await undo;
    expect(task(rig).last).toBeNull();
  });

  it("undoes the press that moved its thread and carried worker in one save", async () => {
    const rig = makeRig("undo-moved-chats");
    const chats = chatsOf([
      chat("x", { role: BOT }),
      chat("g", { role: null }),
      chat("z", { role: BOT }),
      chat("q", { role: BOT }),
      chat("v", { parentChatId: "q", role: { kind: "agent" } }),
    ]);
    changeTaskChoices(
      taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID),
      () => ({
        newest: answerFrom(
          "m0",
          [
            ["g", THREAD_X],
            ["v", WORKER_X],
          ],
          true,
        ),
      }),
    );
    rig.connect();
    const move = chooseChats(rig.way, chats, ["x"], WORKER_Z);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m0",
      choices: [
        { chatId: "g", place: BOT },
        { chatId: "v", place: WORKER_Z },
        { chatId: "x", place: WORKER_Z },
      ],
    });
    rig.respond(
      0,
      answerFrom(
        "m1",
        [
          ["g", BOT],
          ["v", WORKER_Z],
          ["x", WORKER_Z],
        ],
        true,
      ),
    );
    await move;
    const undo = undoLastPress(rig.way, CHATS);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m1",
      choices: [
        { chatId: "g", place: THREAD_X },
        { chatId: "v", place: WORKER_X },
      ],
    });
    rig.respond(
      1,
      answerFrom(
        "m2",
        [
          ["g", THREAD_X],
          ["v", WORKER_X],
        ],
        true,
      ),
    );
    await undo;
    expect(task(rig).last).toBeNull();
  });

  it("leaves the kept press recorded but unavailable after a closed read", async () => {
    const rig = makeRig("undo-closed");
    await keepA(rig);
    const follow = followChatChoices(rig.way, false);
    await rig.next();
    rig.respond(1, answerFrom("closed", [["a", BOT]], false));
    await vi.waitFor(() =>
      expect(task(rig).newest).toEqual(
        answerFrom("closed", [["a", BOT]], false),
      ),
    );
    follow();
    expect(task(rig).last?.chatIds).toEqual(["a"]);
    expect(pressToUndo(task(rig))).toBeNull();
    await undoLastPress(rig.way, CHATS);
    expect(rig.requests).toHaveLength(2);
  });

  it("has no Undo while a press is on the way or after a take back", async () => {
    const rig = makeRig("undo-unavailable");
    await keepA(rig);
    vi.useFakeTimers();
    const takeBack = chooseChats(rig.way, CHATS, ["a"], null);
    expect(pressToUndo(task(rig))).toBeNull();
    await rig.next();
    rig.respond(1, answerFrom("m2", [], true));
    await takeBack;
    expect(pressToUndo(task(rig))).toBeNull();
  });
});
