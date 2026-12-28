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
  type ChatChoicesRig,
  HOST_ID,
  makeRig,
  PERSON_ID,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";

const BOT: ChatChoicePlace = { kind: "bot" };
const AGENT_B: ChatChoicePlace = { kind: "agent", botChatId: "b" };
const WORKER_Z: ChatChoicePlace = { kind: "agent", botChatId: "z" };
const THREAD_X: ChatChoicePlace = { kind: "thread", botChatId: "x" };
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

  it("saves on the list a press started from while a read is on the line", async () => {
    const rig = makeRig("choices-wait-read");
    seed(rig.way.epicId, "old", []);
    rig.connect();
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    expect(rig.requests).toHaveLength(1);
    rig.respond(0, choicesAnswer("r1", [], true));
    await rig.next();
    expect(rig.requests[1]).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "old",
      choices: [{ chatId: "a", place: BOT }],
    });
    rig.respond(1, choicesAnswer("r1", [], true));
    await press;
    stop();
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      "changed-since-asked",
    );
  });

  it("keeps a waiting press on its own newer list after another task save", async () => {
    const rig = makeRig("choices-same-mark-tasks");
    const otherTask = { ...rig.way, epicId: "choices-same-mark-other-task" };
    seed(rig.way.epicId, "m0", []);
    seed(otherTask.epicId, "m0", []);
    rig.connect();
    vi.useFakeTimers();

    const firstTaskPress = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    const otherTaskFirstPress = chooseChats(otherTask, BOTS, ["b"], BOT);
    await rig.next();
    const waitingOtherTaskPress = chooseChats(otherTask, BOTS, ["c"], BOT);

    rig.respond(0, answerFrom("m1", [["a", BOT]], true));
    await firstTaskPress;
    await vi.advanceTimersByTimeAsync(30_000);
    await otherTaskFirstPress;
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: otherTask.epicId,
      mark: "m0",
      choices: [{ chatId: "c", place: BOT }],
    });
    rig.respond(2, answerFrom("m2", [["c", BOT]], true));
    await waitingOtherTaskPress;
  });

  it("does not move a waiting press to a read answer from another device", async () => {
    const rig = makeRig("choices-waiting-newer-list");
    seed(rig.way.epicId, "m0", []);
    rig.connect();
    const stop = followChatChoices(rig.way, false);
    expect((await rig.next()).request).toEqual({
      kind: "read",
      epicId: rig.way.epicId,
    });
    const pressA = chooseChats(rig.way, BOTS, ["a"], BOT);
    const m1 = answerFrom("m1", [["c", BOT]], true);
    rig.respond(0, m1);
    await vi.waitFor(() => expect(state(rig.way.epicId).newest).toEqual(m1));
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m0",
      choices: [{ chatId: "a", place: BOT }],
    });
    const pressB = chooseChats(rig.way, BOTS, ["b"], BOT);
    rig.respond(1, answerFrom("m2", [["a", BOT]], true));
    await pressA;
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m1",
      choices: [
        { chatId: "c", place: BOT },
        { chatId: "b", place: BOT },
      ],
    });
    rig.respond(2, answerFrom("m2", [["a", BOT]], true));
    await pressB;
    expect(state(rig.way.epicId).notChosen.get("b")?.cause.reason).toBe(
      "changed-since-asked",
    );
    stop();
  });

  it("serializes two presses and includes the first kept choice in the second save", async () => {
    const rig = makeRig("choices-two-presses");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const first = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    const second = chooseChats(rig.way, BOTS, ["b"], BOT);
    rig.respond(
      0,
      choicesAnswer(
        "r1",
        [{ chatId: "a", place: BOT, parentChatId: null, status: "waiting" }],
        true,
      ),
    );
    await rig.next();
    expect(rig.requests[1]).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "r1",
      choices: [
        { chatId: "a", place: BOT },
        { chatId: "b", place: BOT },
      ],
    });
    rig.respond(
      1,
      choicesAnswer(
        "r2",
        [
          { chatId: "a", place: BOT, parentChatId: null, status: "waiting" },
          { chatId: "b", place: BOT, parentChatId: null, status: "waiting" },
        ],
        true,
      ),
    );
    await Promise.all([first, second]);
    expect(state(rig.way.epicId).last?.chatIds).toEqual(["b"]);
  });

  it("cancels a queued identical save when the press ends", async () => {
    const rig = makeRig("choices-reconnect-ended-press");
    seed(rig.way.epicId, "m0", []);
    rig.connect();
    vi.useFakeTimers();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    const first = await rig.next();
    rig.reconnect();
    const retried = await rig.next();
    expect(retried.request).toEqual(first.request);

    await vi.advanceTimersByTimeAsync(30_000);
    await press;
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
    rig.fail(0);
    rig.fail(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rig.requests).toHaveLength(2);

    const stop = followChatChoices(rig.way, false);
    expect((await rig.next()).request).toEqual({
      kind: "read",
      epicId: rig.way.epicId,
    });
    const otherDevice = answerFrom("m1", [["c", BOT]], true);
    rig.respond(2, otherDevice);
    await vi.waitFor(() =>
      expect(state(rig.way.epicId).newest).toEqual(otherDevice),
    );
    stop();
    expect(state(rig.way.epicId).newest).toEqual(otherDevice);
  });

  it("keeps a queued press on its original mark after a partial match", async () => {
    const rig = makeRig("choices-partial-match");
    const chats = chatsOf([
      chat("x", { role: BOT }),
      chat("t", {
        parentChatId: "x",
        role: { kind: "thread", botChatId: "x" },
      }),
      chat("z", { role: BOT }),
    ]);
    seed(rig.way.epicId, "m0", [
      { chatId: "t", place: THREAD_X, parentChatId: "x", status: "waiting" },
    ]);
    rig.connect();
    const moveX = chooseChats(rig.way, chats, ["x"], WORKER_Z);
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m0",
      choices: [
        { chatId: "t", place: BOT },
        { chatId: "x", place: WORKER_Z },
      ],
    });
    const moveT = chooseChats(rig.way, chats, ["t"], WORKER_Z);
    const otherDevice = answerFrom("m1", [["t", BOT]], true);
    rig.respond(0, otherDevice);
    await moveX;
    const second = await rig.next();
    expect(second.request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m0",
      choices: [{ chatId: "t", place: WORKER_Z }],
    });
    rig.respond(1, otherDevice);
    await moveT;
    expect(state(rig.way.epicId).notChosen.get("t")?.cause.reason).toBe(
      "changed-since-asked",
    );
    expect(state(rig.way.epicId).newest).toEqual(otherDevice);
  });

  it("keeps a queued press stale when a third chat changed", async () => {
    const rig = makeRig("choices-queued-third-chat-changed");
    seed(rig.way.epicId, "m0", []);
    rig.connect();
    const first = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    const queued = chooseChats(rig.way, BOTS, ["b"], BOT);
    const otherDevice = answerFrom("m1", [["c", BOT]], true);
    rig.respond(0, otherDevice);
    await first;

    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m0",
      choices: [{ chatId: "b", place: BOT }],
    });
    rig.respond(1, otherDevice);
    await queued;
    expect(state(rig.way.epicId).newest).toEqual(otherDevice);
    expect(state(rig.way.epicId).notChosen.get("b")?.cause.reason).toBe(
      "changed-since-asked",
    );
  });

  it("moves two waiting presses on only after the whole prior save was kept", async () => {
    const rig = makeRig("choices-two-waiting-presses");
    seed(rig.way.epicId, "m0", []);
    rig.connect();
    const first = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    const second = chooseChats(rig.way, BOTS, ["b"], BOT);
    const third = chooseChats(rig.way, BOTS, ["c"], BOT);

    rig.respond(0, answerFrom("m1", [["a", BOT]], true));
    await first;
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m1",
      choices: [
        { chatId: "a", place: BOT },
        { chatId: "b", place: BOT },
      ],
    });
    rig.respond(
      1,
      answerFrom(
        "m2",
        [
          ["a", BOT],
          ["b", BOT],
        ],
        true,
      ),
    );
    await second;
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m2",
      choices: [
        { chatId: "a", place: BOT },
        { chatId: "b", place: BOT },
        { chatId: "c", place: BOT },
      ],
    });
    const kept = answerFrom(
      "m3",
      [
        ["a", BOT],
        ["b", BOT],
        ["c", BOT],
      ],
      true,
    );
    rig.respond(2, kept);
    await third;
    expect(state(rig.way.epicId).newest).toEqual(kept);
  });

  it("starts a queued press from the list kept after an earlier partial refusal", async () => {
    const rig = makeRig("choices-queued-after-refusal");
    seed(rig.way.epicId, "m0", []);
    rig.connect();
    const first = chooseChats(rig.way, BOTS, ["a", "b"], BOT);
    await rig.next();
    const second = chooseChats(rig.way, BOTS, ["c"], BOT);
    rig.respond(
      0,
      choicesRefusalAnswer("m0", [], true, [
        { chatId: "b", reason: "not-a-bot", connections: [] },
      ]),
    );
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m0",
      choices: [{ chatId: "a", place: BOT }],
    });
    rig.respond(1, answerFrom("m1", [["a", BOT]], true));
    await first;
    expect((await rig.next()).request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "m1",
      choices: [
        { chatId: "a", place: BOT },
        { chatId: "c", place: BOT },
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
    await second;
    expect(state(rig.way.epicId).newest).toEqual(kept);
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
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    vi.useFakeTimers();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    expect(state(rig.way.epicId).onTheWay.has("a")).toBe(true);
    rig.respond(0, choicesAnswer("closed", [], false));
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

  it("sends on the old mark when a read in flight says the choices are closed", async () => {
    const rig = makeRig("choices-closed-read");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    rig.respond(0, answerFrom("closed", [], false));
    await rig.next();
    expect(rig.requests[1]).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "r0",
      choices: [{ chatId: "a", place: BOT }],
    });
    rig.respond(1, answerFrom("closed", [], false));
    await press;
    stop();
    expect(rig.requests).toHaveLength(2);
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      CAME_LATE,
    );
  });

  it("retries an identical lost first save", async () => {
    const rig = makeRig("lost-first");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    vi.useFakeTimers();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    const first = await rig.next();
    rig.fail(0);
    await vi.advanceTimersByTimeAsync(5_000);
    const retry = await rig.next();
    expect(retry.request).toEqual(first.request);
    rig.respond(1, answerFrom("kept", [["a", BOT]], true));
    await press;
    expect(state(rig.way.epicId).last?.chatIds).toEqual(["a"]);
  });

  it("retries an identical lost replacement save", async () => {
    const rig = makeRig("lost-replace");
    seed(rig.way.epicId, "r0", [
      { chatId: "a", place: AGENT_B, parentChatId: "b", status: "waiting" },
    ]);
    rig.connect();
    vi.useFakeTimers();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    const first = await rig.next();
    rig.fail(0);
    await vi.advanceTimersByTimeAsync(5_000);
    const retry = await rig.next();
    expect(retry.request).toEqual(first.request);
    rig.respond(1, answerFrom("kept", [["a", BOT]], true));
    await press;
    expect(state(rig.way.epicId).last?.chatIds).toEqual(["a"]);
  });

  it("retries an identical lost takeback save", async () => {
    const rig = makeRig("lost-takeback");
    seed(rig.way.epicId, "r0", [
      { chatId: "a", place: BOT, parentChatId: null, status: "waiting" },
    ]);
    rig.connect();
    vi.useFakeTimers();
    const press = chooseChats(rig.way, BOTS, ["a"], null);
    const first = await rig.next();
    rig.fail(0);
    await vi.advanceTimersByTimeAsync(5_000);
    const retry = await rig.next();
    expect(retry.request).toEqual(first.request);
    rig.respond(1, answerFrom("kept", [], true));
    await press;
    expect(state(rig.way.epicId).last).toBeNull();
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
    await undoLastPress(rig.way);
    expect(rig.requests).toEqual([]);
  });

  it("does not overwrite a same-chat choice from an old read", async () => {
    const rig = makeRig("choices-same-chat-changed");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    const otherDevice = choicesAnswer(
      "other-device",
      [
        {
          chatId: "a",
          place: { kind: "agent", botChatId: "b" },
          parentChatId: "b",
          status: "waiting",
        },
      ],
      true,
    );
    rig.respond(0, otherDevice);
    await vi.waitFor(() => expect(rig.pending).toHaveLength(2), {
      timeout: 1_000,
    });
    rig.respond(1, otherDevice);
    await press;
    expect(rig.requests).toHaveLength(2);
    expect(rig.requests[1]).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "r0",
      choices: [{ chatId: "a", place: BOT }],
    });
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      "changed-since-asked",
    );
    expect(state(rig.way.epicId).newest).toEqual(otherDevice);
    stop();
  });

  it("does not rebuild a stale press after another chat changed", async () => {
    const rig = makeRig("choices-other-chat-changed");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    rig.respond(
      0,
      choicesAnswer(
        "other-device",
        [{ chatId: "b", place: BOT, parentChatId: null, status: "waiting" }],
        true,
      ),
    );
    await rig.next();
    expect(rig.requests[1]).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "r0",
      choices: [{ chatId: "a", place: BOT }],
    });
    const otherDevice = choicesAnswer(
      "other-device",
      [{ chatId: "b", place: BOT, parentChatId: null, status: "waiting" }],
      true,
    );
    rig.respond(1, otherDevice);
    await press;
    expect(state(rig.way.epicId).newest).toEqual(otherDevice);
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      "changed-since-asked",
    );
    stop();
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

  it("does not press a chat that is already on the way", async () => {
    const rig = makeRig("choices-same-chat-on-the-way");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const first = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();

    await chooseChats(rig.way, BOTS, ["a"], { kind: "thread", botChatId: "b" });
    expect(rig.requests).toHaveLength(1);
    expect(state(rig.way.epicId).onTheWay.has("a")).toBe(true);

    rig.respond(0, answerFrom("r1", [["a", BOT]], true));
    await first;
    expect(rig.requests).toHaveLength(1);
    expect(choicesOf(state(rig.way.epicId).newest).get("a")).toEqual(BOT);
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

  it("tells the next press what the held thread became", async () => {
    const rig = makeRig("choices-next-press-sees-carried-thread");
    const workerZ: ChatChoicePlace = { kind: "agent", botChatId: "z" };
    const threadX: ChatChoicePlace = { kind: "thread", botChatId: "x" };
    const chats = chatsOf([
      chat("x", { role: BOT }),
      chat("g", { role: null }),
      chat("z", { role: BOT }),
    ]);
    seed(rig.way.epicId, "r0", []);
    rig.connect();

    const thread = chooseChats(rig.way, chats, ["g"], threadX);
    await rig.next();
    const move = chooseChats(rig.way, chats, ["x"], workerZ);
    rig.respond(0, answerFrom("r1", [["g", threadX]], true));
    await thread;

    const moved = await rig.next();
    expect(moved.request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "r1",
      choices: [
        { chatId: "g", place: BOT },
        { chatId: "x", place: workerZ },
      ],
    });
    rig.respond(
      1,
      answerFrom(
        "r2",
        [
          ["x", workerZ],
          ["g", BOT],
        ],
        true,
      ),
    );
    await move;
    expect(state(rig.way.epicId).notChosen.has("g")).toBe(false);
    expect(state(rig.way.epicId).last?.chatIds).toEqual(["x"]);
  });

  it("resends the same mark without a refused chat and records only kept choices", async () => {
    const rig = makeRig("choices-partial-refusal");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const press = chooseChats(rig.way, BOTS, ["a", "b", "c"], BOT);
    await rig.next();
    rig.respond(
      0,
      choicesRefusalAnswer("r0", [], true, [
        { chatId: "b", reason: "not-a-bot", connections: [] },
      ]),
    );
    await rig.next();
    expect(rig.requests[1]).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "r0",
      choices: [
        { chatId: "a", place: BOT },
        { chatId: "c", place: BOT },
      ],
    });
    rig.respond(
      1,
      choicesAnswer(
        "r1",
        [
          { chatId: "a", place: BOT, parentChatId: null, status: "waiting" },
          { chatId: "c", place: BOT, parentChatId: null, status: "waiting" },
        ],
        true,
      ),
    );
    await press;
    expect(state(rig.way.epicId).notChosen.get("b")?.cause.reason).toBe(
      "not-a-bot",
    );
    expect(state(rig.way.epicId).last?.chatIds).toEqual(["a", "c"]);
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

  it("lets an in-flight press outlive the reader and a connection change", async () => {
    const rig = makeRig("choices-reader-closes");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    rig.respond(0, choicesAnswer("r1", [], true));
    await vi.waitFor(() =>
      expect(state(rig.way.epicId).newest?.kind).toBe("choices"),
    );
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    stop();
    vi.useFakeTimers();
    rig.reconnect();
    await vi.advanceTimersByTimeAsync(5_000);
    await rig.next();
    expect(rig.requests[2]).toEqual(rig.requests[1]);
    rig.respond(
      2,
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

  it("ends a press whose turn is still queued after thirty seconds", async () => {
    const rig = makeRig("choices-queued-deadline");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    vi.useFakeTimers();
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await vi.advanceTimersByTimeAsync(30_000);
    await press;
    expect(rig.requests).toHaveLength(1);
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      NO_ANSWER,
    );
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
    stop();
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

    const undo = undoLastPress(rig.way);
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
          ? undoLastPress(rig.way)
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
