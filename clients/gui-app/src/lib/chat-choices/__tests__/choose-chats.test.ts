import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatChoicePlace } from "@traycer/protocol/host/epic/chat-choices";
import {
  chooseChats,
  followChatChoices,
  undoLastPress,
} from "@/lib/chat-choices/choose-chats";
import { botsToChoose, choicesOf } from "@/lib/chat-choices/chat-places";
import {
  CAME_LATE,
  NO_ANSWER,
  changeTaskChoices,
  readTaskChoices,
  taskChoicesKey,
} from "@/lib/chat-choices/chat-choices-store";
import {
  chat,
  chatsOf,
  choicesAnswer,
  answerFrom,
  choicesRefusalAnswer,
  choiceComputer,
  type ChatChoicesRig,
  HOST_ID,
  makeRig,
  PERSON_ID,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";

const BOT: ChatChoicePlace = { kind: "bot" };
const AGENT_B: ChatChoicePlace = { kind: "agent", botChatId: "b" };
const WORKER_Z: ChatChoicePlace = { kind: "agent", botChatId: "z" };
const BOTS = chatsOf([
  chat("a", { role: null }),
  chat("b", { role: null }),
  chat("c", { role: null }),
]);

function seed(
  epicId: string,
  mark: string,
  choices: readonly {
    readonly chatId: string;
    readonly place: ChatChoicePlace;
    readonly parentChatId: string | null;
    readonly status: "waiting" | "changed";
  }[],
): void {
  changeTaskChoices(taskChoicesKey(PERSON_ID, epicId, HOST_ID), () => ({
    newest: choicesAnswer(mark, choices, true),
  }));
}

function state(epicId: string) {
  return readTaskChoices(taskChoicesKey(PERSON_ID, epicId, HOST_ID));
}

async function timeOutFirstPress(rig: ChatChoicesRig): Promise<void> {
  seed(rig.way.epicId, "m0", []);
  rig.connect();
  const first = chooseChats(rig.way, BOTS, ["a"], BOT);
  await rig.next();
  await vi.advanceTimersByTimeAsync(30_000);
  await first;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("one list and one request for each task and computer", () => {
  it("rejects a circle before sending and ignores a second press in flight", async () => {
    const rig = makeRig("choices-circle-before-send");
    const chats = chatsOf([
      chat("w", { role: null }),
      chat("x", { role: BOT }),
      chat("b", { parentChatId: "w", role: BOT }),
    ]);
    const computer = choiceComputer({ mark: "m0", open: true, choices: [] });
    changeTaskChoices(
      taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID),
      () => ({
        newest: answerFrom("m0", [], true),
      }),
    );
    rig.connect();
    const moveW = chooseChats(rig.way, chats, ["w"], {
      kind: "agent",
      botChatId: "x",
    });
    await rig.next();
    const before = state(rig.way.epicId);
    const whileWIsOut = chooseChats(rig.way, chats, ["x"], {
      kind: "agent",
      botChatId: "b",
    });
    expect(rig.requests).toHaveLength(1);
    expect(state(rig.way.epicId)).toEqual(before);
    computer.answer(rig, 0);
    computer.serve(rig);
    await moveW;
    const afterWEnds = chooseChats(rig.way, chats, ["x"], {
      kind: "agent",
      botChatId: "b",
    });
    await Promise.all([whileWIsOut, afterWEnds]);
    expect(rig.requests).toHaveLength(1);
    expect(state(rig.way.epicId).notChosen.get("x")?.cause.reason).toBe(
      "not-allowed",
    );
    expect(state(rig.way.epicId).newest).toEqual(
      answerFrom("m1", [["w", { kind: "agent", botChatId: "x" }]], true),
    );
  });

  it("keeps the three choices when taking the first back would make a circle", async () => {
    const rig = makeRig("choices-circle-on-takeback");
    const workerQ: ChatChoicePlace = { kind: "agent", botChatId: "q" };
    const workerP: ChatChoicePlace = { kind: "agent", botChatId: "p" };
    const chats = chatsOf([
      chat("g", { parentChatId: "a", role: null }),
      chat("a", { role: BOT }),
      chat("p", { parentChatId: "g", role: BOT }),
      chat("q", { parentChatId: "b", role: BOT }),
      chat("b", { role: BOT }),
    ]);
    const computer = choiceComputer({ mark: "m0", open: true, choices: [] });
    seed(rig.way.epicId, "m0", []);
    rig.connect();
    for (const [chatId, place] of [
      ["g", BOT],
      ["a", workerQ],
      ["b", workerP],
    ] as const) {
      const press = chooseChats(rig.way, chats, [chatId], place);
      await rig.next();
      computer.answer(rig, rig.requests.length - 1);
      await press;
    }
    const before = state(rig.way.epicId).newest;
    computer.serve(rig);
    await chooseChats(rig.way, chats, ["g"], null);
    expect(rig.requests).toHaveLength(3);
    expect(state(rig.way.epicId).newest).toEqual(before);
    expect(state(rig.way.epicId).notChosen.get("g")?.cause.reason).toBe(
      "not-allowed",
    );
  });

  it("does not send a press made on a list another device already changed", async () => {
    const rig = makeRig("choices-known-stale-before-send");
    const chats = chatsOf([
      chat("w", { role: null }),
      chat("x", { role: BOT }),
    ]);
    const computer = choiceComputer({ mark: "m0", open: true, choices: [] });
    seed(rig.way.epicId, "m0", []);
    rig.connect();
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    const press = chooseChats(rig.way, chats, ["w"], {
      kind: "thread",
      botChatId: "x",
    });
    computer.saveFromOtherDevice([["w", { kind: "thread", botChatId: "x" }]]);
    computer.answer(rig, 0);
    computer.serve(rig);
    await press;
    stop();
    expect(rig.requests).toHaveLength(1);
    expect(state(rig.way.epicId).notChosen.has("w")).toBe(false);
    expect(state(rig.way.epicId).last).toBeNull();
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
  });

  it("ignores a second press in flight, then carries a thread on the fresh list", async () => {
    const rig = makeRig("choices-second-press-after-read");
    const workerZ: ChatChoicePlace = { kind: "agent", botChatId: "z" };
    const threadX: ChatChoicePlace = { kind: "thread", botChatId: "x" };
    const chats = chatsOf([
      chat("w", { role: null }),
      chat("x", { role: BOT }),
      chat("z", { role: BOT }),
    ]);
    const computer = choiceComputer({ mark: "m0", open: true, choices: [] });
    seed(rig.way.epicId, "m0", []);
    rig.connect();
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    const first = chooseChats(rig.way, chats, ["w"], threadX);
    const whileFirstIsOut = chooseChats(rig.way, chats, ["x"], workerZ);
    expect(rig.requests).toHaveLength(1);
    computer.saveFromOtherDevice([["w", threadX]]);
    computer.answer(rig, 0);
    computer.serve(rig);
    await Promise.all([first, whileFirstIsOut]);
    expect(rig.requests).toHaveLength(1);
    const second = chooseChats(rig.way, chats, ["x"], workerZ);
    await second;
    stop();
    expect(rig.requests[1]).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m1",
      choices: [
        { chatId: "w", place: BOT },
        { chatId: "x", place: workerZ },
      ],
    });
    expect(state(rig.way.epicId).newest).toEqual(
      answerFrom(
        "m2",
        [
          ["w", BOT],
          ["x", workerZ],
        ],
        true,
      ),
    );
  });

  it("reads every five seconds only after the earlier read answers when often", async () => {
    const rig = makeRig("choices-often");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    vi.useFakeTimers();
    const stop = followChatChoices(rig.way, true);
    const first = await rig.next();
    expect(first.request).toEqual({ kind: "read", epicId: rig.way.epicId });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rig.requests).toHaveLength(1);
    rig.respond(0, answerFrom("r1", [], true));
    await vi.advanceTimersByTimeAsync(5_000);
    const second = await rig.next();
    expect(second.request).toEqual({ kind: "read", epicId: rig.way.epicId });
    rig.respond(1, answerFrom("r2", [], true));
    stop();
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
    expect(state(rig.way.epicId).notChosen.size).toBe(0);
    expect(state(rig.way.epicId).last).toBeNull();
  });

  it("reads only once in sixty seconds without often", async () => {
    const rig = makeRig("choices-not-often");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    vi.useFakeTimers();
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    rig.respond(0, answerFrom("r1", [], true));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rig.requests).toEqual([{ kind: "read", epicId: rig.way.epicId }]);
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
    expect(state(rig.way.epicId).notChosen.size).toBe(0);
    expect(state(rig.way.epicId).last).toBeNull();
    stop();
  });

  it("sends a press after an in-flight read with the same mark", async () => {
    const rig = makeRig("choices-wait-read-same-mark");
    const computer = choiceComputer({ mark: "m0", open: true, choices: [] });
    seed(rig.way.epicId, "m0", []);
    rig.connect();
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    computer.answer(rig, 0);
    await rig.next();
    expect(rig.requests[1]).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m0",
      choices: [{ chatId: "a", place: BOT }],
    });
    computer.answer(rig, 1);
    await press;
    stop();
    expect(state(rig.way.epicId).last?.chatIds).toEqual(["a"]);
  });

  it("ignores a press while another is out and accepts it after that press ends", async () => {
    const rig = makeRig("choices-one-press-at-a-time");
    const computer = choiceComputer({ mark: "m0", open: true, choices: [] });
    seed(rig.way.epicId, "m0", []);
    rig.connect();
    const first = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    const before = state(rig.way.epicId);
    await chooseChats(rig.way, BOTS, ["b"], BOT);
    expect(rig.requests).toHaveLength(1);
    expect(state(rig.way.epicId)).toEqual(before);
    computer.answer(rig, 0);
    await first;

    const second = chooseChats(rig.way, BOTS, ["b"], BOT);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m1",
      choices: [
        { chatId: "a", place: BOT },
        { chatId: "b", place: BOT },
      ],
    });
    computer.answer(rig, 1);
    await second;
    expect(state(rig.way.epicId).last?.chatIds).toEqual(["b"]);
  });

  it("filters the other device's circle before a valid press", async () => {
    const rig = makeRig("choices-cycle-after-other-device");
    const chats = chatsOf([
      chat("a", { role: BOT }),
      chat("b", { role: BOT }),
      chat("p", { parentChatId: "a", role: BOT }),
      chat("q", { parentChatId: "b", role: BOT }),
      chat("z", { role: BOT }),
    ]);
    seed(rig.way.epicId, "m0", []);
    rig.connect();
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    const otherDevice = answerFrom(
      "m1",
      [["a", { kind: "agent", botChatId: "q" }]],
      true,
    );
    rig.respond(0, otherDevice);
    await vi.waitFor(() =>
      expect(state(rig.way.epicId).newest).toEqual(otherDevice),
    );
    stop();

    const targetIds = botsToChoose(
      ["b"],
      chats,
      choicesOf(state(rig.way.epicId).newest),
      null,
    ).map(({ chatId }) => chatId);
    expect(targetIds).toContain("z");
    expect(targetIds).not.toContain("p");
    const press = chooseChats(rig.way, chats, ["b"], WORKER_Z);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m1",
      choices: [
        { chatId: "a", place: { kind: "agent", botChatId: "q" } },
        { chatId: "b", place: WORKER_Z },
      ],
    });
    const kept = answerFrom(
      "m2",
      [
        ["a", { kind: "agent", botChatId: "q" }],
        ["b", WORKER_Z],
      ],
      true,
    );
    rig.respond(1, kept);
    await press;
    expect(state(rig.way.epicId).newest).toEqual(kept);
    expect(state(rig.way.epicId).notChosen.has("b")).toBe(false);
  });

  it("says the choice came late and does not retry after a closed answer", async () => {
    const rig = makeRig("choices-came-late");
    const computer = choiceComputer({ mark: "m0", open: true, choices: [] });
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    vi.useFakeTimers();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    expect(state(rig.way.epicId).onTheWay.has("a")).toBe(true);
    computer.close();
    computer.answer(rig, 0);
    await press;
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      CAME_LATE,
    );
    await vi.advanceTimersByTimeAsync(60_000);
    rig.reconnect();
    expect(rig.requests).toHaveLength(1);
  });

  it("accepts a just-in-time choice in a closed answer without a word", async () => {
    const rig = makeRig("choices-just-in-time");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    rig.respond(0, answerFrom("closed-kept", [["a", BOT]], false));
    await press;
    expect(state(rig.way.epicId).notChosen.has("a")).toBe(false);
    expect(state(rig.way.epicId).newest).toEqual(
      answerFrom("closed-kept", [["a", BOT]], false),
    );
  });

  it("ends a press without sending after a read finds a closed list", async () => {
    const rig = makeRig("choices-closed-read");
    const computer = choiceComputer({ mark: "m0", open: true, choices: [] });
    seed(rig.way.epicId, "m0", []);
    rig.connect();
    vi.useFakeTimers();
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    computer.close();
    computer.answer(rig, 0);
    computer.serve(rig);
    await press;
    stop();
    expect(rig.requests).toHaveLength(1);
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      CAME_LATE,
    );
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
  });

  it("sends nothing when the current list is already closed", async () => {
    const rig = makeRig("choices-already-closed");
    const computer = choiceComputer({ mark: "m0", open: false, choices: [] });
    changeTaskChoices(
      taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID),
      () => ({
        newest: answerFrom("m0", [], false),
      }),
    );
    rig.connect();
    computer.serve(rig);
    await chooseChats(rig.way, BOTS, ["a"], BOT);
    expect(rig.requests).toEqual([]);
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      CAME_LATE,
    );
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
  });

  it("silently takes back a choice when the current list is closed", async () => {
    const rig = makeRig("choices-closed-takeback");
    const computer = choiceComputer({
      mark: "m0",
      open: false,
      choices: [
        { chatId: "a", place: BOT, parentChatId: null, status: "waiting" },
      ],
    });
    changeTaskChoices(
      taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID),
      () => ({
        newest: answerFrom("m0", [["a", BOT]], false),
      }),
    );
    rig.connect();
    computer.serve(rig);
    await chooseChats(rig.way, BOTS, ["a"], null);
    expect(rig.requests).toEqual([]);
    expect(state(rig.way.epicId).notChosen.has("a")).toBe(false);
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
  });

  it.each(["a read", "the answer to its save"] as const)(
    "reports the worker's new bot when first found in %s",
    async (firstNotice) => {
      const rig = makeRig(`choices-absent-worker-${firstNotice}`);
      const workerX: ChatChoicePlace = { kind: "agent", botChatId: "x" };
      const workerZ: ChatChoicePlace = { kind: "agent", botChatId: "z" };
      const chats = chatsOf([
        chat("w", { parentChatId: "x", role: { kind: "agent" } }),
        chat("x", { role: BOT }),
        chat("z", { role: BOT }),
      ]);
      const initial = [
        { chatId: "w", place: BOT, parentChatId: null, status: "waiting" },
      ] as const;
      const computer = choiceComputer({
        mark: "m0",
        open: true,
        choices: initial,
      });
      seed(rig.way.epicId, "m0", initial);
      rig.connect();

      let stop: (() => void) | null = null;
      if (firstNotice === "a read") {
        stop = followChatChoices(rig.way, false);
        expect((await rig.next()).request).toEqual({
          kind: "read",
          epicId: rig.way.epicId,
        });
      }
      const press = chooseChats(rig.way, chats, ["w"], workerX);
      if (firstNotice === "the answer to its save") {
        expect((await rig.next()).request).toEqual({
          kind: "save",
          epicId: rig.way.epicId,
          mark: "m0",
          choices: [],
        });
      }
      computer.saveFromOtherDevice([["x", workerZ]]);
      computer.answer(rig, 0);
      if (firstNotice === "a read") computer.serve(rig);
      await press;
      stop?.();

      expect(rig.requests).toHaveLength(1);
      expect(state(rig.way.epicId).notChosen.get("w")?.cause.reason).toBe(
        "changed-since-asked",
      );
      expect(state(rig.way.epicId).notChosen.get("w")?.wanted).toEqual(workerX);
      expect(state(rig.way.epicId).last).toBeNull();
      expect(state(rig.way.epicId).newest).toEqual(
        answerFrom("m1", [["x", workerZ]], true),
      );
      expect(state(rig.way.epicId).onTheWay.size).toBe(0);
    },
  );

  it("times out a press waiting behind its read without sending it", async () => {
    const rig = makeRig("choices-timeout-waiting-read");
    seed(rig.way.epicId, "m0", []);
    rig.connect();
    vi.useFakeTimers();
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await vi.advanceTimersByTimeAsync(30_000);
    await press;
    stop();
    expect(rig.requests).toHaveLength(1);
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      NO_ANSWER,
    );
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
  });

  it.each([
    { name: "first", initial: [], place: BOT, after: [["a", BOT]], undo: true },
    {
      name: "replacement",
      initial: [["a", AGENT_B]],
      place: BOT,
      after: [["a", BOT]],
      undo: true,
    },
    {
      name: "takeback",
      initial: [["a", BOT]],
      place: null,
      after: [],
      undo: false,
    },
  ] as const)(
    "retries a lost $name save that the computer kept before losing its answer",
    async ({ after, initial, name: action, place, undo: canUndo }) => {
      const rig = makeRig(`lost-${action}`);
      const computerChoices = initial.map(([chatId, choice]) => ({
        chatId,
        place: choice,
        parentChatId: choice.kind === "bot" ? null : choice.botChatId,
        status: "waiting" as const,
      }));
      const computer = choiceComputer({
        mark: "m0",
        open: true,
        choices: computerChoices,
      });
      seed(rig.way.epicId, "m0", computerChoices);
      rig.connect();
      vi.useFakeTimers();
      const press = chooseChats(rig.way, BOTS, ["a"], place);
      const first = await rig.next();
      computer.loseAnswer(rig, 0);
      rig.fail(0);
      await vi.advanceTimersByTimeAsync(5_000);
      const retry = await rig.next();
      expect(retry.request).toEqual(first.request);
      computer.answer(rig, 1);
      await press;
      expect(state(rig.way.epicId).newest).toEqual(
        answerFrom("m1", after, true),
      );
      if (canUndo) {
        expect(state(rig.way.epicId).last?.chatIds).toEqual(["a"]);
        expect(state(rig.way.epicId).last?.made).toEqual(
          answerFrom("m1", after, true),
        );
      } else {
        expect(state(rig.way.epicId).last).toBeNull();
      }
    },
  );

  it("retries an identical save after none", async () => {
    const rig = makeRig("lost-none");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    vi.useFakeTimers();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    const first = await rig.next();
    rig.respond(0, { kind: "none", reason: "not-kept" });
    await vi.advanceTimersByTimeAsync(5_000);
    const retry = await rig.next();
    expect(retry.request).toEqual(first.request);
    rig.respond(1, answerFrom("kept", [["a", BOT]], true));
    await press;
  });

  it("retries an identical save after none", async () => {
    const rig = makeRig("lost-none");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    vi.useFakeTimers();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    const first = await rig.next();
    rig.respond(0, { kind: "none", reason: "not-kept" });
    await vi.advanceTimersByTimeAsync(5_000);
    const retry = await rig.next();
    expect(retry.request).toEqual(first.request);
    rig.respond(1, answerFrom("kept", [["a", BOT]], true));
    await press;
  });

  it("retries a lost save immediately when the connection returns", async () => {
    const rig = makeRig("lost-connection-retry");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    vi.useFakeTimers();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    const first = await rig.next();
    rig.fail(0);
    rig.reconnect();
    const retry = await rig.next();
    expect(retry.request).toEqual(first.request);
    rig.respond(1, answerFrom("kept", [["a", BOT]], true));
    await press;
  });

  it("ends a press with no usable answer after thirty seconds", async () => {
    const rig = makeRig("choices-no-answer");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    vi.useFakeTimers();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    await vi.advanceTimersByTimeAsync(30_000);
    await press;
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      NO_ANSWER,
    );
  });

  it("retries a timed-out choice against the latest read list", async () => {
    vi.useFakeTimers();
    const rig = makeRig("choices-timeout-retry-after-read");
    await timeOutFirstPress(rig);

    const otherDevice = answerFrom("m1", [["c", BOT]], true);
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    rig.respond(1, otherDevice);
    await vi.waitFor(() =>
      expect(state(rig.way.epicId).newest).toEqual(otherDevice),
    );
    stop();

    const retry = chooseChats(rig.way, BOTS, ["a"], BOT);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m1",
      choices: [
        { chatId: "c", place: BOT },
        { chatId: "a", place: BOT },
      ],
    });
    const kept = answerFrom(
      "m2",
      [
        ["a", BOT],
        ["c", BOT],
      ],
      true,
    );
    rig.respond(2, kept);
    await retry;
    expect(state(rig.way.epicId).newest).toEqual(kept);
    expect(state(rig.way.epicId).notChosen.has("a")).toBe(false);
  });

  it("retries a timed-out choice against its old mark without a read", async () => {
    vi.useFakeTimers();
    const rig = makeRig("choices-timeout-retry-unread");
    await timeOutFirstPress(rig);

    const retry = chooseChats(rig.way, BOTS, ["a"], BOT);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m0",
      choices: [{ chatId: "a", place: BOT }],
    });
    const otherDevice = answerFrom("m1", [["c", BOT]], true);
    rig.respond(1, otherDevice);
    await retry;
    expect(state(rig.way.epicId).newest).toEqual(otherDevice);
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      "changed-since-asked",
    );

    const oneMore = chooseChats(rig.way, BOTS, ["a"], BOT);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m1",
      choices: [
        { chatId: "c", place: BOT },
        { chatId: "a", place: BOT },
      ],
    });
    const kept = answerFrom(
      "m2",
      [
        ["a", BOT],
        ["c", BOT],
      ],
      true,
    );
    rig.respond(2, kept);
    await oneMore;
    expect(state(rig.way.epicId).newest).toEqual(kept);
  });

  it("retries a timed-out choice already kept on the old mark", async () => {
    vi.useFakeTimers();
    const rig = makeRig("choices-timeout-retry-kept");
    await timeOutFirstPress(rig);

    const retry = chooseChats(rig.way, BOTS, ["a"], BOT);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m0",
      choices: [{ chatId: "a", place: BOT }],
    });
    const alreadyKept = answerFrom("m1", [["a", BOT]], true);
    rig.respond(1, alreadyKept);
    await retry;
    expect(state(rig.way.epicId).newest).toEqual(alreadyKept);
    expect(state(rig.way.epicId).notChosen.has("a")).toBe(false);
  });

  it("does not send when the requested place is already in effect", async () => {
    const rig = makeRig("choices-no-op");
    seed(rig.way.epicId, "r0", [
      { chatId: "a", place: BOT, parentChatId: null, status: "waiting" },
    ]);
    rig.connect();

    await chooseChats(rig.way, BOTS, ["a"], BOT);
    await undoLastPress(rig.way, BOTS);
    expect(rig.requests).toEqual([]);
  });

  it("handles two devices changing the same moment, then saves the newest choice on retry", async () => {
    const rig = makeRig("choices-same-moment");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    rig.respond(
      0,
      choicesAnswer(
        "other",
        [
          {
            chatId: "a",
            place: { kind: "agent", botChatId: "b" },
            parentChatId: "b",
            status: "waiting",
          },
        ],
        true,
      ),
    );
    await press;
    expect(state(rig.way.epicId).notChosen.get("a")?.wanted).toEqual(BOT);
    const retry = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    expect(rig.requests[1]).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "other",
      choices: [{ chatId: "a", place: BOT }],
    });
    rig.respond(
      1,
      choicesAnswer(
        "kept",
        [{ chatId: "a", place: BOT, parentChatId: null, status: "waiting" }],
        true,
      ),
    );
    await retry;
  });

  it("does not press when the newest answer is none", async () => {
    const rig = makeRig("choices-none-before-press");
    rig.connect();
    vi.useFakeTimers();
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    rig.respond(0, { kind: "none", reason: "not-found" });
    await vi.advanceTimersByTimeAsync(0);

    await chooseChats(rig.way, BOTS, ["a"], BOT);
    expect(rig.requests).toHaveLength(1);
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
    expect(state(rig.way.epicId).notChosen.size).toBe(0);
    stop();
  });

  it("refuses a press that would exceed the hundred-choice limit without sending", async () => {
    const rig = makeRig("choices-limit");
    const existing = Array.from({ length: 100 }, (_, index) => ({
      chatId: `saved-${String(index)}`,
      place: BOT,
      parentChatId: null,
      status: "waiting" as const,
    }));
    seed(rig.way.epicId, "r100", existing);
    rig.connect();

    await chooseChats(rig.way, BOTS, ["a"], BOT);
    expect(rig.requests).toEqual([]);
    const newest = state(rig.way.epicId).newest;
    expect(newest?.kind === "choices" ? newest.choices : null).toHaveLength(
      100,
    );
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      "too-many",
    );
  });

  it("sends the hundredth choice when ninety-nine are already saved", async () => {
    const rig = makeRig("choices-exactly-one-hundred");
    const existing = Array.from({ length: 99 }, (_, index) => ({
      chatId: `saved-${String(index)}`,
      place: BOT,
      parentChatId: null,
      status: "waiting" as const,
    }));
    seed(rig.way.epicId, "m99", existing);
    rig.connect();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m99",
      choices: [
        ...existing.map(({ chatId, place }) => ({ chatId, place })),
        {
          chatId: "a",
          place: BOT,
        },
      ],
    });
    const kept = answerFrom(
      "m100",
      [
        ...existing.map(({ chatId, place }) => [chatId, place] as const),
        ["a", BOT],
      ],
      true,
    );
    rig.respond(0, kept);
    await press;
    expect(state(rig.way.epicId).newest).toEqual(kept);
  });

  it("refuses 101 new choices at once without sending any", async () => {
    const rig = makeRig("choices-101-at-once");
    const chats = chatsOf(
      Array.from({ length: 101 }, (_, index) =>
        chat(`new-${String(index)}`, { role: null }),
      ),
    );
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    await chooseChats(rig.way, chats, [...chats.keys()], BOT);
    expect(rig.requests).toEqual([]);
    expect(state(rig.way.epicId).notChosen.size).toBe(101);
    expect(
      [...state(rig.way.epicId).notChosen.values()].every(
        ({ cause }) => cause.reason === "too-many",
      ),
    ).toBe(true);
  });

  it("keeps a word through none, then ends it on a different choice and the next press", async () => {
    const rig = makeRig("choices-word-ends");
    seed(rig.way.epicId, "r0", [
      { chatId: "a", place: BOT, parentChatId: null, status: "waiting" },
    ]);
    changeTaskChoices(
      taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID),
      () => ({
        notChosen: new Map([
          [
            "a",
            {
              cause: { reason: "changed-since-asked", connections: [] },
              wanted: { kind: "thread", botChatId: "b" },
              stood: BOT,
            },
          ],
        ]),
      }),
    );
    rig.connect();
    const firstRead = followChatChoices(rig.way, false);
    await rig.next();
    rig.respond(0, { kind: "none", reason: "not-kept" });
    await vi.waitFor(() =>
      expect(state(rig.way.epicId).newest?.kind).toBe("none"),
    );
    expect(choicesOf(state(rig.way.epicId).newest).size).toBe(0);
    expect(state(rig.way.epicId).notChosen.has("a")).toBe(true);
    firstRead();

    const secondRead = followChatChoices(rig.way, false);
    await rig.next();
    const changedPlace: ChatChoicePlace = { kind: "agent", botChatId: "b" };
    rig.respond(1, answerFrom("r2", [["a", changedPlace]], true));
    await vi.waitFor(() =>
      expect(state(rig.way.epicId).notChosen.has("a")).toBe(false),
    );
    secondRead();

    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    rig.respond(2, answerFrom("r3", [["a", BOT]], true));
    await press;
    expect(state(rig.way.epicId).notChosen.has("a")).toBe(false);
  });

  it("clears an old word as soon as its chat is pressed again", async () => {
    const rig = makeRig("choices-word-clears-on-press");
    const wanted: ChatChoicePlace = { kind: "thread", botChatId: "b" };
    seed(rig.way.epicId, "r0", [
      { chatId: "a", place: BOT, parentChatId: null, status: "waiting" },
    ]);
    changeTaskChoices(
      taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID),
      () => ({
        notChosen: new Map([
          [
            "a",
            {
              cause: { reason: "changed-since-asked", connections: [] },
              wanted,
              stood: BOT,
            },
          ],
        ]),
      }),
    );
    rig.connect();

    const press = chooseChats(rig.way, BOTS, ["a"], wanted);
    await rig.next();
    expect(state(rig.way.epicId).notChosen.has("a")).toBe(false);
    expect(state(rig.way.epicId).onTheWay.has("a")).toBe(true);
    rig.respond(0, answerFrom("r1", [["a", wanted]], true));
    await press;
  });

  it("lets a press outlive the reader that showed its list", async () => {
    const rig = makeRig("choices-reader-closes");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    rig.respond(0, choicesAnswer("r1", [], true));
    await vi.waitFor(() =>
      expect(state(rig.way.epicId).newest).toEqual(
        choicesAnswer("r1", [], true),
      ),
    );
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    stop();
    rig.respond(
      1,
      choicesAnswer(
        "r2",
        [{ chatId: "a", place: BOT, parentChatId: null, status: "waiting" }],
        true,
      ),
    );
    await press;
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
    expect(state(rig.way.epicId).notChosen.has("a")).toBe(false);
  });

  it("sends no ordinary host method for a press, refusal, late close or Undo", async () => {
    const rig = makeRig("choices-no-ordinary-method");
    seed(rig.way.epicId, "m0", []);
    rig.connect();
    const whole = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    rig.respond(0, answerFrom("m1", [["a", BOT]], true));
    await whole;

    const refused = chooseChats(rig.way, BOTS, ["b"], BOT);
    await rig.next();
    rig.respond(
      1,
      choicesRefusalAnswer(
        "m1",
        [{ chatId: "a", place: BOT, parentChatId: null, status: "waiting" }],
        true,
        [{ chatId: "b", reason: "not-a-bot", connections: [] }],
      ),
    );
    await refused;

    const undo = undoLastPress(rig.way, BOTS);
    await rig.next();
    rig.respond(2, answerFrom("m2", [], true));
    await undo;

    const late = chooseChats(rig.way, BOTS, ["c"], BOT);
    await rig.next();
    rig.respond(3, answerFrom("closed", [], false));
    await late;

    expect(rig.methods.map(({ method }) => method)).toEqual([
      "epic.chatChoices",
      "epic.chatChoices",
      "epic.chatChoices",
      "epic.chatChoices",
    ]);
    expect(rig.methods).toHaveLength(rig.requests.length);
  });

  it.each(["choice", "takeback", "undo", "old-place"] as const)(
    "retries the exact save until the task closes for a late %s",
    async (action) => {
      const rig = makeRig(`choices-late-close-${action}`);
      const chatId = action === "old-place" ? "x" : "a";
      const chats =
        action === "old-place"
          ? chatsOf([chat("x", { role: BOT }), chat("z", { role: BOT })])
          : BOTS;
      const previous: {
        readonly chatId: string;
        readonly place: ChatChoicePlace;
        readonly parentChatId: string | null;
        readonly status: "waiting";
      }[] = [];
      if (action === "old-place")
        previous.push({
          chatId,
          place: { kind: "agent", botChatId: "z" },
          parentChatId: "z",
          status: "waiting",
        });
      else if (action !== "undo")
        previous.push({
          chatId: "a",
          place: BOT,
          parentChatId: null,
          status: "waiting",
        });
      seed(rig.way.epicId, "r0", previous);
      rig.connect();
      vi.useFakeTimers();
      if (action === "undo") {
        const first = chooseChats(rig.way, chats, ["a"], BOT);
        await rig.next();
        rig.respond(0, answerFrom("kept", [["a", BOT]], true));
        await first;
      }
      let wanted: ChatChoicePlace | null = { kind: "thread", botChatId: "b" };
      if (action === "takeback") wanted = null;
      else if (action === "old-place") wanted = BOT;
      const press =
        action === "undo"
          ? undoLastPress(rig.way, BOTS)
          : chooseChats(rig.way, chats, [chatId], wanted);
      const firstRequestIndex = action === "undo" ? 1 : 0;
      await rig.next();
      rig.fail(firstRequestIndex);
      await vi.advanceTimersByTimeAsync(5_000);
      await rig.next();
      rig.fail(firstRequestIndex + 1);
      await vi.advanceTimersByTimeAsync(5_000);
      await rig.next();
      expect(rig.requests[firstRequestIndex + 1]).toEqual(
        rig.requests[firstRequestIndex],
      );
      expect(rig.requests[firstRequestIndex + 2]).toEqual(
        rig.requests[firstRequestIndex],
      );
      rig.respond(
        firstRequestIndex + 2,
        choicesAnswer(
          "closed",
          action === "old-place"
            ? [
                {
                  chatId,
                  place: { kind: "agent", botChatId: "z" },
                  parentChatId: "z",
                  status: "waiting",
                },
              ]
            : [{ chatId, place: BOT, parentChatId: null, status: "waiting" }],
          false,
        ),
      );
      await press;
      expect(state(rig.way.epicId).onTheWay.size).toBe(0);
      if (action === "choice") {
        expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
          CAME_LATE,
        );
        expect(state(rig.way.epicId).newest).toEqual(
          choicesAnswer(
            "closed",
            [
              {
                chatId: "a",
                place: BOT,
                parentChatId: null,
                status: "waiting",
              },
            ],
            false,
          ),
        );
      } else {
        expect(state(rig.way.epicId).notChosen.has(chatId)).toBe(false);
      }
      rig.reconnect();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(rig.requests).toHaveLength(firstRequestIndex + 3);
    },
  );
});
