import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatChoicePlace } from "@traycer/protocol/host/epic/chat-choices";
import {
  chooseChats,
  followChatChoices,
  undoLastPress,
} from "@/lib/chat-choices/choose-chats";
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
  choicesRefusalAnswer,
  HOST_ID,
  makeRig,
  PERSON_ID,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";
import { useAuthStore } from "@/stores/auth/auth-store";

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
  it("waits for a read already on the line, then saves the whole list with its mark", async () => {
    const rig = makeRig("choices-wait-read");
    seed(rig.way.epicId, "old", []);
    rig.connect();
    const stop = followChatChoices(rig.way, false);
    await vi.waitFor(() => expect(rig.requests).toHaveLength(1));
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    expect(rig.requests).toHaveLength(1);
    rig.respond(0, choicesAnswer("r1", [], true));
    await vi.waitFor(() => expect(rig.requests).toHaveLength(2));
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
    await vi.waitFor(() => expect(rig.requests).toHaveLength(1));
    const second = chooseChats(rig.way, BOTS, ["b"], BOT);
    rig.respond(
      0,
      choicesAnswer(
        "r1",
        [{ chatId: "a", place: BOT, parentChatId: null, status: "waiting" }],
        true,
      ),
    );
    await vi.waitFor(() => expect(rig.requests).toHaveLength(2));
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
    await vi.waitFor(() => expect(rig.requests).toHaveLength(1));
    expect(state(rig.way.epicId).onTheWay.has("a")).toBe(true);
    rig.respond(0, choicesAnswer("closed", [], false));
    await press;
    expect(state(rig.way.epicId).onTheWay.size).toBe(0);
    expect(state(rig.way.epicId).notChosen.get("a")?.cause.reason).toBe(
      CAME_LATE,
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rig.requests).toHaveLength(1);
  });

  it("retries an identical save after an error and ends when the answer keeps it", async () => {
    const rig = makeRig("choices-retry");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    vi.useFakeTimers();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await vi.waitFor(() => expect(rig.requests).toHaveLength(1));
    const sent = rig.requests[0];
    rig.fail(0);
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(rig.requests).toHaveLength(2));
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
    await vi.waitFor(() => expect(rig.requests).toHaveLength(1));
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
    await vi.waitFor(() => expect(rig.requests).toHaveLength(1));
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
    await vi.waitFor(() => expect(rig.requests).toHaveLength(2));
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
  it("does not replace a concurrent choice for the same chat", async () => {
    const rig = makeRig("choices-same-chat-changed");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await vi.waitFor(() => expect(rig.requests).toHaveLength(1));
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
  });

  it("keeps another chat's concurrent choice in the whole saved list", async () => {
    const rig = makeRig("choices-other-chat-changed");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await vi.waitFor(() => expect(rig.requests).toHaveLength(1));
    rig.respond(
      0,
      choicesAnswer(
        "other-device",
        [
          { chatId: "a", place: BOT, parentChatId: null, status: "waiting" },
          { chatId: "b", place: BOT, parentChatId: null, status: "waiting" },
        ],
        true,
      ),
    );
    await press;
    expect(rig.requests).toHaveLength(1);
    expect(state(rig.way.epicId).newest).toEqual(
      choicesAnswer(
        "other-device",
        [
          { chatId: "a", place: BOT, parentChatId: null, status: "waiting" },
          { chatId: "b", place: BOT, parentChatId: null, status: "waiting" },
        ],
        true,
      ),
    );
  });

  it("undoes the last kept press with one save based on the newest list", async () => {
    const rig = makeRig("choices-undo");
    seed(rig.way.epicId, "r1", [
      { chatId: "a", place: BOT, parentChatId: null, status: "waiting" },
      { chatId: "c", place: BOT, parentChatId: null, status: "waiting" },
    ]);
    changeTaskChoices(
      taskChoicesKey(PERSON_ID, rig.way.epicId, HOST_ID),
      () => ({
        last: {
          chatIds: ["a"],
          changes: new Map([["a", { before: null, after: BOT }]]),
        },
      }),
    );
    rig.connect();
    const undo = undoLastPress(rig.way, BOTS);
    await vi.waitFor(() => expect(rig.requests).toHaveLength(1));
    expect(rig.requests[0]).toEqual({
      kind: "save",
      epicId: rig.way.epicId,
      mark: "r1",
      choices: [{ chatId: "c", place: BOT }],
    });
    rig.respond(
      0,
      choicesAnswer(
        "r2",
        [{ chatId: "c", place: BOT, parentChatId: null, status: "waiting" }],
        true,
      ),
    );
    await undo;
    expect(state(rig.way.epicId).last).toBeNull();
  });

  it("resends the same mark without a refused chat and records only kept choices", async () => {
    const rig = makeRig("choices-partial-refusal");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const press = chooseChats(rig.way, BOTS, ["a", "b", "c"], BOT);
    await vi.waitFor(() => expect(rig.requests).toHaveLength(1));
    rig.respond(
      0,
      choicesRefusalAnswer("r0", [], true, [
        { chatId: "b", reason: "not-a-bot", connections: [] },
      ]),
    );
    await vi.waitFor(() => expect(rig.requests).toHaveLength(2));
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

  it("lets an in-flight press outlive the reader and a connection change", async () => {
    const rig = makeRig("choices-reader-closes");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const stop = followChatChoices(rig.way, false);
    await vi.waitFor(() => expect(rig.requests).toHaveLength(1));
    rig.respond(0, choicesAnswer("r1", [], true));
    await vi.waitFor(() =>
      expect(state(rig.way.epicId).newest?.kind).toBe("choices"),
    );
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await vi.waitFor(() => expect(rig.requests).toHaveLength(2));
    stop();
    vi.useFakeTimers();
    rig.reconnect();
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(rig.requests).toHaveLength(3));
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
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    const press = chooseChats(rig.way, BOTS, ["a"], BOT);
    await vi.waitFor(() => expect(rig.requests).toHaveLength(1));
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
    expect(rig.requests).toHaveLength(1);
  });
  it("lets each queued press keep its own thirty-second deadline and reads before the next save", async () => {
    const rig = makeRig("choices-queued-deadline");
    seed(rig.way.epicId, "r0", []);
    rig.connect();
    vi.useFakeTimers();
    const first = chooseChats(rig.way, BOTS, ["a"], BOT);
    await vi.waitFor(() => expect(rig.requests).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(3_000);
    const second = chooseChats(rig.way, BOTS, ["b"], BOT);
    await vi.advanceTimersByTimeAsync(27_000);
    await first;
    await vi.waitFor(() => expect(rig.requests).toHaveLength(2));
    expect(rig.requests[1]).toEqual({ kind: "read", epicId: rig.way.epicId });
    rig.respond(1, choicesAnswer("r1", [], true));
    await vi.waitFor(() => expect(rig.requests).toHaveLength(3));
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
      await vi.waitFor(() => expect(rig.requests).toHaveLength(1));
      rig.fail(0);
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.waitFor(() => expect(rig.requests).toHaveLength(2));
      rig.fail(1);
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.waitFor(() => expect(rig.requests).toHaveLength(3));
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
      } else {
        expect(state(rig.way.epicId).notChosen.has("a")).toBe(false);
      }
    },
  );
});
