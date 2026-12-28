import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatChoicePlace } from "@traycer/protocol/host/epic/chat-choices";
import {
  chooseChats,
  followChatChoices,
  undoLastPress,
} from "@/lib/chat-choices/choose-chats";
import { choicesOf } from "@/lib/chat-choices/chat-places";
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
  HOST_ID,
  makeRig,
  PERSON_ID,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";

const BOT: ChatChoicePlace = { kind: "bot" };
const AGENT_B: ChatChoicePlace = { kind: "agent", botChatId: "b" };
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

  it("waits for a read already on the line, then saves the whole list with its mark", async () => {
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
      mark: "r1",
      choices: [{ chatId: "a", place: BOT }],
    });
    rig.respond(
      1,
      choicesAnswer(
        "r2",
        [{ chatId: "a", place: BOT, parentChatId: null, status: "waiting" }],
        true,
      ),
    );
    await press;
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

  it("sends no save when the read already says the choices are closed", async () => {
    const rig = makeRig("choices-closed-read");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    rig.respond(0, answerFrom("closed", [], false));
    await press;
    stop();
    expect(rig.requests).toEqual([{ kind: "read", epicId: rig.way.epicId }]);
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      CAME_LATE,
    );
  });

  it.each(["first", "replace", "takeback"] as const)(
    "retries an identical lost %s save",
    async (mode) => {
      const rig = makeRig(`lost-${mode}`);
      const before =
        mode === "first"
          ? []
          : [
              {
                chatId: "a",
                place: mode === "replace" ? AGENT_B : BOT,
                parentChatId: mode === "replace" ? "b" : null,
                status: "waiting" as const,
              },
            ];
      seed(rig.way.epicId, "r0", before);
      rig.connect();
      vi.useFakeTimers();
      const place = mode === "takeback" ? null : BOT;
      const press = chooseChats(rig.way, BOTS, ["a"], place);
      const first = await rig.next();
      rig.fail(0);
      await vi.advanceTimersByTimeAsync(5_000);
      const retry = await rig.next();
      expect(retry.request).toEqual(first.request);
      rig.respond(
        1,
        answerFrom("kept", mode === "takeback" ? [] : [["a", BOT]], true),
      );
      await press;
      expect(state(rig.way.epicId).notChosen.has("a")).toBe(false);
      if (mode === "takeback") {
        expect(state(rig.way.epicId).last).toBeNull();
      } else {
        expect(state(rig.way.epicId).last?.chatIds).toEqual(["a"]);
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

  it("does not save when the read in flight finds another choice for this chat", async () => {
    const rig = makeRig("choices-same-chat-changed");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    rig.respond(
      0,
      choicesAnswer(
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
      ),
    );
    await press;
    expect(rig.requests).toHaveLength(1);
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      "changed-since-asked",
    );
    stop();
  });

  it("keeps another chat's concurrent choice in the whole saved list", async () => {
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
      mark: "other-device",
      choices: [
        { chatId: "b", place: BOT },
        { chatId: "a", place: BOT },
      ],
    });
    rig.respond(
      1,
      choicesAnswer(
        "saved",
        [
          { chatId: "b", place: BOT, parentChatId: null, status: "waiting" },
          { chatId: "a", place: BOT, parentChatId: null, status: "waiting" },
        ],
        true,
      ),
    );
    await press;
    expect(state(rig.way.epicId).newest?.kind).toBe("choices");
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

  it("lets each queued press keep its own thirty-second deadline and reads before the next save", async () => {
    const rig = makeRig("choices-queued-deadline");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    vi.useFakeTimers();
    const first = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    await vi.advanceTimersByTimeAsync(3_000);
    const second = chooseChats(rig.way, BOTS, ["b"], BOT);
    await vi.advanceTimersByTimeAsync(27_000);
    await first;
    await rig.next();
    expect(rig.requests[1]).toEqual({ kind: "read", epicId: rig.way.epicId });
    rig.respond(1, choicesAnswer("r1", [], true));
    await rig.next();
    expect(rig.requests[2]).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "r1",
      choices: [{ chatId: "b", place: BOT }],
    });
    rig.respond(
      2,
      choicesAnswer(
        "r2",
        [{ chatId: "b", place: BOT, parentChatId: null, status: "waiting" }],
        true,
      ),
    );
    await second;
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
