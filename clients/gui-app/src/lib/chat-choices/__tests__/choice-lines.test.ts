import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ChatChoicePlace,
  ChatChoicesResponse,
} from "@traycer/protocol/host/epic/chat-choices";
import {
  chooseChats,
  followChatChoices,
} from "@/lib/chat-choices/choose-chats";
import {
  changeTaskChoices,
  readTaskChoices,
  taskChoicesKey,
  useChatChoicesStore,
} from "@/lib/chat-choices/chat-choices-store";
import {
  answerFrom,
  chat,
  chatsOf,
  choicesAnswer,
  HOST_ID,
  makeRig,
  PERSON_ID,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCloudEpicTasksPagesStore } from "@/stores/epics/cloud-epic-tasks-pages-store";

const BOT: ChatChoicePlace = { kind: "bot" };
const CHATS = chatsOf([
  chat("a", { role: null }),
  chat("b", { role: null }),
  chat("c", { role: null }),
]);

function seed(epicId: string, mark: string): void {
  changeTaskChoices(taskChoicesKey(PERSON_ID, epicId, HOST_ID), () => ({
    newest: answerFrom(mark, [], true),
  }));
}

function state(epicId: string) {
  return readTaskChoices(taskChoicesKey(PERSON_ID, epicId, HOST_ID));
}

const invalidAnswers = [
  [
    "unknown status",
    () =>
      Object.assign(answerFrom("bad-status", [], true), {
        choices: [
          {
            chatId: "a",
            place: BOT,
            parentChatId: null,
            status: "unknown",
          },
        ],
      }),
  ],
  [
    "unknown place",
    () =>
      Object.assign(answerFrom("bad-place", [], true), {
        choices: [
          {
            chatId: "a",
            place: { kind: "unknown" },
            parentChatId: null,
            status: "waiting",
          },
        ],
      }),
  ],
  [
    "duplicate chat",
    () =>
      Object.assign(answerFrom("duplicate", [], true), {
        choices: [
          { chatId: "a", place: BOT, parentChatId: null, status: "waiting" },
          { chatId: "a", place: BOT, parentChatId: null, status: "waiting" },
        ],
      }),
  ],
  [
    "101 choices",
    () =>
      Object.assign(answerFrom("too-many", [], true), {
        choices: Array.from({ length: 101 }, (_, index) => ({
          chatId: `chat-${String(index)}`,
          place: BOT,
          parentChatId: null,
          status: "waiting" as const,
        })),
      }),
  ],
] satisfies readonly (readonly [string, () => ChatChoicesResponse])[];

afterEach(() => vi.useRealTimers());

describe("choice request lines", () => {
  it("does not put a late read answer in the next person's store", async () => {
    const rig = makeRig("choices-person-change-read");
    seed(rig.way.epicId, "old");
    rig.connect();
    vi.useFakeTimers();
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
    await vi.advanceTimersByTimeAsync(0);
    expect(state(rig.way.epicId).newest).toBeNull();
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
    expect(state(rig.way.epicId).notChosen.size).toBe(0);
    expect(state(rig.way.epicId).last).toBeNull();
    const otherPerson = readTaskChoices(
      taskChoicesKey("another-person", rig.way.epicId, HOST_ID),
    );
    expect(otherPerson.newest).toBeNull();
    expect(otherPerson.onTheWay.size).toBe(0);
    expect(otherPerson.notChosen.size).toBe(0);
    expect(otherPerson.last).toBeNull();
    stop();
  });

  it("does not put a late save answer in the next person's store", async () => {
    const rig = makeRig("choices-person-change-save");
    seed(rig.way.epicId, "old");
    rig.connect();
    const press = chooseChats(rig.way, CHATS, ["a"], BOT);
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
    rig.respond(0, answerFrom("late-save", [["a", BOT]], true));
    await press;
    expect(state(rig.way.epicId).newest).toBeNull();
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
    expect(state(rig.way.epicId).notChosen.size).toBe(0);
    expect(state(rig.way.epicId).last).toBeNull();
    const otherPerson = readTaskChoices(
      taskChoicesKey("another-person", rig.way.epicId, HOST_ID),
    );
    expect(otherPerson.newest).toBeNull();
    expect(otherPerson.onTheWay.size).toBe(0);
    expect(otherPerson.notChosen.size).toBe(0);
    expect(otherPerson.last).toBeNull();
  });

  it("ends an in-flight press on sign-out without carrying it into another person's session", async () => {
    const rig = makeRig("choices-sign-out");
    vi.useFakeTimers();
    seed(rig.way.epicId, "r0");
    rig.connect();
    const press = chooseChats(rig.way, CHATS, ["a"], BOT);
    await rig.next();
    useAuthStore.setState({
      status: "signed-out",
      contextMetadata: null,
      profile: null,
    });
    await press;
    expect(
      useChatChoicesStore
        .getState()
        .tasks.has(taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID)),
    ).toBe(false);
    rig.respond(0, answerFrom("late-save", [["a", BOT]], true));
    await vi.advanceTimersByTimeAsync(0);
    expect(state(rig.way.epicId).newest).toBeNull();
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
    expect(state(rig.way.epicId).notChosen.size).toBe(0);
    expect(state(rig.way.epicId).last).toBeNull();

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
    expect(state(rig.way.epicId).newest).toBeNull();
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
    expect(state(rig.way.epicId).notChosen.size).toBe(0);
    expect(state(rig.way.epicId).last).toBeNull();
    const otherPerson = readTaskChoices(
      taskChoicesKey("another-person", rig.way.epicId, HOST_ID),
    );
    expect(otherPerson.newest).toBeNull();
    expect(otherPerson.onTheWay.size).toBe(0);
    expect(otherPerson.notChosen.size).toBe(0);
    expect(otherPerson.last).toBeNull();
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: PERSON_ID,
        userName: PERSON_ID,
        email: "choices@example.test",
      },
      contextMetadata: { userId: PERSON_ID, username: PERSON_ID },
    });
    const follow = followChatChoices(rig.way, false);
    expect((await rig.next()).request).toEqual({
      kind: "read",
      epicId: rig.way.epicId,
    });
    expect(state(rig.way.epicId).newest).toBeNull();
    follow();
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
    expect(state(rig.way.epicId).notChosen.has("a")).toBe(false);
  });

  it("ends a press when its task is deleted", async () => {
    const rig = makeRig("choices-task-deleted");
    vi.useFakeTimers();
    seed(rig.way.epicId, "r0");
    rig.connect();
    const press = chooseChats(rig.way, CHATS, ["a"], BOT);
    await rig.next();
    useCloudEpicTasksPagesStore
      .getState()
      .recordDeletedEpicIdsForScope(HOST_ID, PERSON_ID, [rig.way.epicId]);
    await press;
    expect(
      useChatChoicesStore
        .getState()
        .tasks.has(taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID)),
    ).toBe(false);
    expect(state(rig.way.epicId).newest).toBeNull();
    rig.respond(0, answerFrom("late-delete", [["a", BOT]], true));
    await vi.advanceTimersByTimeAsync(0);
    expect(state(rig.way.epicId).newest).toBeNull();
    rig.reconnect();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rig.requests).toHaveLength(1);
  });

  it("keeps task and computer choice lines separate", async () => {
    const rig = makeRig("choices-scopes");
    const secondTask = { ...rig.way, epicId: "choices-other-task" };
    const otherComputer = { ...rig.way, hostId: "choices-other-computer" };
    seed(rig.way.epicId, "a0");
    seed(secondTask.epicId, "b0");
    changeTaskChoices(
      taskChoicesKey(PERSON_ID, rig.way.epicId, otherComputer.hostId),
      () => ({ newest: choicesAnswer("c0", [], true) }),
    );
    rig.connect();

    const first = chooseChats(rig.way, CHATS, ["a"], BOT);
    const second = chooseChats(secondTask, CHATS, ["b"], BOT);
    const third = chooseChats(otherComputer, CHATS, ["c"], BOT);
    await vi.waitFor(() => expect(rig.pending).toHaveLength(3), {
      timeout: 1_000,
    });
    const requests = [await rig.next(), await rig.next(), await rig.next()];
    expect(requests.map(({ request }) => request)).toEqual([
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

  it("retries after the response from a replaced connection arrives late", async () => {
    const rig = makeRig("choices-old-connection");
    vi.useFakeTimers();
    seed(rig.way.epicId, "r0");
    rig.connect();
    const press = chooseChats(rig.way, CHATS, ["a"], BOT);
    await rig.next();
    rig.reconnect();
    rig.respond(0, answerFrom("late", [["a", BOT]], true));
    await vi.advanceTimersByTimeAsync(5_000);
    await rig.next();
    expect(rig.requests[1]).toEqual(rig.requests[0]);
    rig.respond(1, answerFrom("kept", [["a", BOT]], true));
    await press;
  });

  it.each(invalidAnswers)(
    "keeps the previous list when a read answers with %s",
    async (_name, invalid) => {
      const rig = makeRig(`choices-invalid-read-${_name}`);
      seed(rig.way.epicId, "previous");
      rig.connect();
      vi.useFakeTimers();
      const stop = followChatChoices(rig.way, false);
      await rig.next();
      rig.respondUnchecked(0, invalid());
      await vi.advanceTimersByTimeAsync(0);
      stop();
      expect(state(rig.way.epicId).newest).toEqual(
        answerFrom("previous", [], true),
      );
    },
  );

  it("retries the identical save after an unchecked answer fails validation", async () => {
    const rig = makeRig("choices-invalid-save");
    seed(rig.way.epicId, "previous");
    rig.connect();
    vi.useFakeTimers();
    const press = chooseChats(rig.way, CHATS, ["a"], BOT);
    const first = await rig.next();
    const invalid: ChatChoicesResponse = Object.assign(
      answerFrom("bad-status", [], true),
      {
        choices: [
          {
            chatId: "a",
            place: BOT,
            parentChatId: null,
            status: "unknown",
          },
        ],
      },
    );
    rig.respondUnchecked(0, invalid);
    await vi.advanceTimersByTimeAsync(0);
    expect(state(rig.way.epicId).newest).toEqual(
      answerFrom("previous", [], true),
    );
    await vi.advanceTimersByTimeAsync(5_000);
    const retry = await rig.next();
    expect(retry.request).toEqual(first.request);
    rig.respond(1, answerFrom("kept", [["a", BOT]], true));
    await press;
  });
});
