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
  answerFrom,
  choicesAnswer,
  choicesRefusalAnswer,
  HOST_ID,
  makeRig,
  PERSON_ID,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCloudEpicTasksPagesStore } from "@/stores/epics/cloud-epic-tasks-pages-store";

const BOT: ChatChoicePlace = { kind: "bot" };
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

  it("retries an identical save after an error and ends when the answer keeps it", async () => {
    const rig = makeRig("choices-retry");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    vi.useFakeTimers();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    const sent = rig.requests[0];
    rig.fail(0);
    await vi.advanceTimersByTimeAsync(5_000);
    await rig.next();
    expect(rig.requests[1]).toEqual(sent);
    rig.respond(
      1,
      choicesAnswer(
        "r1",
        [{ chatId: "a", place: BOT, parentChatId: null, status: "waiting" }],
        true,
      ),
    );
    await press;
    expect(state(rig.way.epicId).notChosen.has("a")).toBe(false);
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

  it("does not count a response from a connection that was replaced", async () => {
    const rig = makeRig("choices-old-connection");
    vi.useFakeTimers();
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    rig.reconnect();
    rig.respond(
      0,
      choicesAnswer(
        "late",
        [{ chatId: "a", place: BOT, parentChatId: null, status: "waiting" }],
        true,
      ),
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await rig.next();
    expect(rig.requests[1]).toEqual(rig.requests[0]);
    rig.respond(
      1,
      choicesAnswer(
        "kept",
        [{ chatId: "a", place: BOT, parentChatId: null, status: "waiting" }],
        true,
      ),
    );
    await press;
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

  it("undoes the last kept press with one save based on the newest list", async () => {
    const rig = makeRig("choices-undo");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const first = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    rig.respond(0, answerFrom("r1", [["a", BOT]], true));
    await first;
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    rig.respond(
      1,
      answerFrom(
        "r2",
        [
          ["a", BOT],
          ["c", BOT],
        ],
        true,
      ),
    );
    await vi.waitFor(() => {
      const newest = state(rig.way.epicId).newest;
      expect(newest?.kind === "choices" ? newest.mark : null).toBe("r2");
    });
    stop();
    const undo = undoLastPress(rig.way, BOTS);
    const undoRequest = await rig.next();
    expect(undoRequest.request).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "r2",
      choices: [{ chatId: "c", place: BOT }],
    });
    rig.respond(2, answerFrom("r3", [["c", BOT]], true));
    await undo;
    expect(state(rig.way.epicId).last).toBeNull();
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

  it("ends an in-flight press on sign-out without carrying it into another person's session", async () => {
    const rig = makeRig("choices-sign-out");
    vi.useFakeTimers();
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    useAuthStore.setState({
      status: "signed-out",
      contextMetadata: null,
      profile: null,
    });
    await press;
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
    expect(state(rig.way.epicId).notChosen.has("a")).toBe(false);
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "another-person",
        userName: "another-person",
        email: "other@example.test",
      },
      contextMetadata: { userId: "another-person", username: "another-person" },
    });
    rig.reconnect();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rig.requests).toHaveLength(1);
  });

  it("does not put a late read answer in the next person's store", async () => {
    const rig = makeRig("choices-person-change-read");
    seed(rig.way.epicId, "old", []);
    rig.connect();
    const stop = followChatChoices(rig.way, false);
    await rig.next();
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "another-person",
        userName: "another-person",
        email: "other@example.test",
      },
      contextMetadata: { userId: "another-person", username: "another-person" },
    });
    rig.respond(0, answerFrom("late", [["a", BOT]], true));
    stop();
    expect(state(rig.way.epicId).newest).toEqual(answerFrom("old", [], true));
    expect(
      readTaskChoices(taskChoicesKey("another-person", rig.way.epicId, HOST_ID))
        .newest,
    ).toBeNull();
    expect(rig.requests).toHaveLength(1);
  });

  it("ends a press when its task is deleted", async () => {
    const rig = makeRig("choices-task-deleted");
    vi.useFakeTimers();
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await rig.next();
    useCloudEpicTasksPagesStore
      .getState()
      .recordDeletedEpicIdsForScope(HOST_ID, PERSON_ID, [rig.way.epicId]);
    await press;
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
    expect(state(rig.way.epicId).notChosen.has("a")).toBe(false);
    rig.reconnect();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rig.requests).toHaveLength(1);
  });

  it("keeps task and computer choice lines separate", async () => {
    const rig = makeRig("choices-scopes");
    const secondTask = { ...rig.way, epicId: "choices-other-task" };
    const otherComputer = { ...rig.way, hostId: "choices-other-computer" };
    seed(rig.way.epicId, "a0", []);
    seed(secondTask.epicId, "b0", []);
    changeTaskChoices(
      taskChoicesKey(PERSON_ID, rig.way.epicId, otherComputer.hostId),
      () => ({ newest: choicesAnswer("c0", [], true) }),
    );
    rig.connect();

    const first = chooseChats(rig.way, BOTS, ["a"], BOT);
    const second = chooseChats(secondTask, BOTS, ["b"], BOT);
    const third = chooseChats(otherComputer, BOTS, ["c"], BOT);
    const firstRequest = await rig.next();
    const secondRequest = await rig.next();
    const thirdRequest = await rig.next();
    expect([
      firstRequest.request,
      secondRequest.request,
      thirdRequest.request,
    ]).toEqual([
      {
        kind: "save",
        epicId: rig.way.epicId,
        mark: "a0",
        choices: [{ chatId: "a", place: BOT }],
      },
      {
        kind: "save",
        epicId: secondTask.epicId,
        mark: "b0",
        choices: [{ chatId: "b", place: BOT }],
      },
      {
        kind: "save",
        epicId: rig.way.epicId,
        mark: "c0",
        choices: [{ chatId: "c", place: BOT }],
      },
    ]);
    rig.respond(0, answerFrom("a1", [["a", BOT]], true));
    rig.respond(1, answerFrom("b1", [["b", BOT]], true));
    rig.respond(2, answerFrom("c1", [["c", BOT]], true));
    await Promise.all([first, second, third]);
    expect(state(rig.way.epicId).newest).toEqual(
      answerFrom("a1", [["a", BOT]], true),
    );
    expect(state(secondTask.epicId).newest).toEqual(
      answerFrom("b1", [["b", BOT]], true),
    );
    expect(
      readTaskChoices(
        taskChoicesKey(PERSON_ID, rig.way.epicId, otherComputer.hostId),
      ).newest,
    ).toEqual(answerFrom("c1", [["c", BOT]], true));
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

  it.each(["choice", "takeback", "undo"] as const)(
    "retries the exact save until the task closes for a late %s",
    async (action) => {
      const rig = makeRig(`choices-late-close-${action}`);
      seed(rig.way.epicId, "r0", [
        { chatId: "a", place: BOT, parentChatId: null, status: "waiting" },
      ]);
      if (action === "undo") {
        changeTaskChoices(
          taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID),
          () => ({
            last: {
              chatIds: ["a"],
              changes: new Map([["a", { before: null, after: BOT }]]),
            },
          }),
        );
      }
      rig.connect();
      vi.useFakeTimers();
      const press =
        action === "undo"
          ? undoLastPress(rig.way, BOTS)
          : chooseChats(
              rig.way,
              BOTS,
              ["a"],
              action === "takeback" ? null : { kind: "thread", botChatId: "b" },
            );
      await rig.next();
      rig.fail(0);
      await vi.advanceTimersByTimeAsync(5_000);
      await rig.next();
      rig.fail(1);
      await vi.advanceTimersByTimeAsync(5_000);
      await rig.next();
      expect(rig.requests[1]).toEqual(rig.requests[0]);
      expect(rig.requests[2]).toEqual(rig.requests[0]);
      rig.respond(
        2,
        choicesAnswer(
          "closed",
          [{ chatId: "a", place: BOT, parentChatId: null, status: "waiting" }],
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
        expect(state(rig.way.epicId).notChosen.has("a")).toBe(false);
      }
      rig.reconnect();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(rig.requests).toHaveLength(3);
    },
  );
});
