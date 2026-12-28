import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatChoicePlace } from "@traycer/protocol/host/epic/chat-choices";
import {
  chooseChats,
  followChatChoices,
  undoLastPress,
} from "@/lib/chat-choices/choose-chats";
import {
  changeTaskChoices,
  lastPressOf,
  pressToUndo,
  readTaskChoices,
  taskChoicesKey,
} from "@/lib/chat-choices/chat-choices-store";
import {
  answerFrom,
  chat,
  chatsOf,
  choicesRefusalAnswer,
  type ChatChoicesRig,
  HOST_ID,
  makeRig,
  PERSON_ID,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";

const BOT: ChatChoicePlace = { kind: "bot" };
const AGENT_B: ChatChoicePlace = { kind: "agent", botChatId: "b" };
const CHATS = chatsOf([
  chat("a", { role: null }),
  chat("b", { role: null }),
  chat("c", { role: null }),
]);
const THREAD_X: ChatChoicePlace = { kind: "thread", botChatId: "x" };
const WORKER_X: ChatChoicePlace = { kind: "agent", botChatId: "x" };
const WORKER_Z: ChatChoicePlace = { kind: "agent", botChatId: "z" };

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
  it("undoes the press on the newest list and keeps another chat chosen elsewhere", async () => {
    const rig = makeRig("undo-third-chat");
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
    await vi.waitFor(() => {
      const newest = task(rig).newest;
      expect(newest?.kind === "choices" ? newest.mark : null).toBe("m2");
    });
    follow();
    const undo = undoLastPress(rig.way, CHATS);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m2",
      choices: [{ chatId: "c", place: BOT }],
    });
    rig.respond(2, answerFrom("m3", [["c", BOT]], true));
    await undo;
    expect(task(rig).newest?.kind).toBe("choices");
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
    expect(lastPressOf(task(rig))).toBeNull();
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

    const undo = undoLastPress(rig.way, chats);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m1",
      choices: [
        { chatId: "c", place: BOT },
        { chatId: "x", place: WORKER_Z },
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
    const undo = undoLastPress(rig.way, chats);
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
    expect(lastPressOf(task(rig))?.chatIds).toEqual(["a"]);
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
