import { describe, expect, it } from "vitest";
import type { ChatChoicePlace } from "@traycer/protocol/host/epic/chat-choices";
import {
  botsToChoose,
  canTakeBack,
  chatsToChoose,
  choicesWith,
  placeOf,
  standingChats,
} from "@/lib/chat-choices/chat-places";
import { ownBotRankKey } from "@/lib/bots-in-tasks/bot-order";
import {
  chat,
  chatsOf,
  choicesAnswer,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";

const BOT: ChatChoicePlace = { kind: "bot" };
const WORKER_A: ChatChoicePlace = { kind: "agent", botChatId: "a" };
const WORKER_B: ChatChoicePlace = { kind: "agent", botChatId: "b" };
const THREAD_A: ChatChoicePlace = { kind: "thread", botChatId: "a" };
const WORKER_X: ChatChoicePlace = { kind: "agent", botChatId: "x" };
const WORKER_Z: ChatChoicePlace = { kind: "agent", botChatId: "z" };
const WORKER_Q: ChatChoicePlace = { kind: "agent", botChatId: "q" };
const THREAD_X: ChatChoicePlace = { kind: "thread", botChatId: "x" };
const THREAD_Z: ChatChoicePlace = { kind: "thread", botChatId: "z" };

const matrixChats = chatsOf([
  chat("x", { role: BOT }),
  chat("w", { parentChatId: "x", role: { kind: "agent" } }),
  chat("ww", { parentChatId: "w", role: { kind: "agent" } }),
  chat("z", { role: BOT }),
  chat("g", { role: null }),
]);

describe("where chats will be during migration", () => {
  it("offers taking back a plain grey bot but not a missing choice", () => {
    const chats = chatsOf([chat("grey", { role: null })]);
    const choices = new Map<string, ChatChoicePlace>([["grey", BOT]]);

    expect(canTakeBack("grey", chats, choices)).toBe(true);
    expect(canTakeBack("missing", chats, choices)).toBe(false);
  });

  it("does not offer taking back a bot when it would close a circle", () => {
    const workerQ: ChatChoicePlace = { kind: "agent", botChatId: "q" };
    const workerP: ChatChoicePlace = { kind: "agent", botChatId: "p" };
    const chats = chatsOf([
      chat("g", { parentChatId: "a", role: null }),
      chat("a", { role: BOT }),
      chat("p", { parentChatId: "g", role: BOT }),
      chat("q", { parentChatId: "b", role: BOT }),
      chat("b", { role: BOT }),
    ]);
    const choices = new Map<string, ChatChoicePlace>([
      ["g", BOT],
      ["a", workerQ],
      ["b", workerP],
    ]);

    expect(canTakeBack("g", chats, choices)).toBe(false);
  });
  it.each([
    ["x", BOT, []],
    ["x", WORKER_Z, [["x", WORKER_Z]]],
    ["x", THREAD_Z, [["x", THREAD_Z]]],
    ["w", BOT, [["w", BOT]]],
    ["w", WORKER_X, []],
    ["w", WORKER_Z, [["w", WORKER_Z]]],
    ["w", THREAD_X, [["w", THREAD_X]]],
    ["w", THREAD_Z, [["w", THREAD_Z]]],
    ["ww", BOT, [["ww", BOT]]],
    ["ww", WORKER_X, []],
    ["ww", WORKER_Z, [["ww", WORKER_Z]]],
    ["ww", THREAD_X, [["ww", THREAD_X]]],
    ["ww", THREAD_Z, [["ww", THREAD_Z]]],
    ["g", BOT, [["g", BOT]]],
    ["g", WORKER_X, [["g", WORKER_X]]],
    ["g", WORKER_Z, [["g", WORKER_Z]]],
    ["g", THREAD_X, [["g", THREAD_X]]],
    ["g", THREAD_Z, [["g", THREAD_Z]]],
  ] as const satisfies readonly (readonly [
    string,
    ChatChoicePlace,
    readonly (readonly [string, ChatChoicePlace])[],
  ])[])(
    "choicesWith leaves only the needed choice for %s as %s",
    (chatId, place, expected) => {
      expect(
        choicesWith(new Map(), new Map([[chatId, place]]), matrixChats),
      ).toEqual(new Map<string, ChatChoicePlace>(expected));
    },
  );

  it("prefers a choice, and resolves a certain worker through its chat ancestry", () => {
    const chats = chatsOf([
      chat("a", { role: BOT }),
      chat("b", { parentChatId: "a", role: { kind: "agent" } }),
      chat("c", { parentChatId: "b", role: { kind: "agent" } }),
      chat("grey", { parentChatId: "a", role: null }),
    ]);
    const choices = new Map([["c", WORKER_B]]);

    expect(placeOf("b", chats, new Map())).toEqual(WORKER_A);
    expect(placeOf("c", chats, new Map())).toEqual(WORKER_A);
    expect(placeOf("c", chats, choices)).toEqual(WORKER_B);
    expect(placeOf("grey", chats, new Map())).toBeNull();
  });

  it("uses the answer's parent for chosen chats and keeps standing chats where they were", () => {
    const chats = chatsOf([
      chat("a", { role: BOT }),
      chat("b", { parentChatId: "a", role: { kind: "agent" } }),
      chat("c", { role: null }),
      chat("d", { role: BOT }),
      chat("unknown", { role: null }),
      chat("origin", {
        parentChatId: "a",
        role: { kind: "thread", botChatId: "a" },
        canChoose: false,
      }),
      chat("nested-thread", {
        parentChatId: "origin",
        role: { kind: "thread", botChatId: "a" },
        canChoose: false,
      }),
    ]);
    const answer = choicesAnswer(
      "m1",
      [{ chatId: "b", place: WORKER_A, parentChatId: "c", status: "waiting" }],
      true,
    );
    const standing = standingChats(chats, answer);

    expect(standing.get("b")).toEqual({ place: WORKER_A, parentChatId: "c" });
    expect(standing.get("d")).toEqual({ place: BOT, parentChatId: null });
    expect(standing.get("a")).toEqual({ place: BOT, parentChatId: null });
    expect(standing.get("unknown")).toEqual({
      place: null,
      parentChatId: null,
    });
    expect(standing.get("nested-thread")).toEqual({
      place: THREAD_A,
      parentChatId: "a",
    });
  });

  it("offers bots in sidebar order, excluding selected, archived, unknown, and still-under choices", () => {
    const chats = chatsOf([
      chat("self", { role: BOT, createdAt: 1 }),
      chat("own", { role: BOT, createdAt: 2 }),
      chat("certain", {
        role: BOT,
        createdAt: 3,
      }),
      chat("archived", { role: BOT, archived: true, createdAt: 4 }),
      chat("grey", { role: null, createdAt: 5 }),
      chat("nested", { parentChatId: "self", role: BOT, createdAt: 6 }),
      chat("worker", {
        parentChatId: "own",
        role: { kind: "agent" },
        createdAt: 7,
      }),
    ]);
    const choices = new Map([["grey", BOT]]);

    expect(
      botsToChoose(["self"], chats, choices, [
        ownBotRankKey("certain"),
        ownBotRankKey("own"),
        ownBotRankKey("self"),
        ownBotRankKey("nested"),
        ownBotRankKey("grey"),
      ]).map(({ chatId }) => chatId),
    ).toEqual(["certain", "own", "grey"]);
  });

  it("offers nested workers chosen as bots when they can be chosen", () => {
    const chats = chatsOf([
      chat("self", { role: BOT }),
      chat("worker", {
        parentChatId: "self",
        role: { kind: "agent" },
      }),
    ]);

    expect(
      botsToChoose(["self"], chats, new Map([["worker", BOT]]), null).map(
        ({ chatId }) => chatId,
      ),
    ).toEqual(["worker"]);
  });

  it("filters bots that would close a cycle through stored parent choices", () => {
    const chats = chatsOf([
      chat("a", { role: BOT }),
      chat("b", { role: BOT }),
      chat("p", { parentChatId: "a", role: BOT }),
      chat("q", { parentChatId: "b", role: BOT }),
    ]);
    const choices = new Map<string, ChatChoicePlace>([
      ["a", { kind: "agent", botChatId: "q" }],
    ]);

    expect(
      botsToChoose(["b"], chats, choices, null).map(({ chatId }) => chatId),
    ).toEqual([]);
    expect(
      botsToChoose(["b"], chats, new Map(), null).map(({ chatId }) => chatId),
    ).toEqual(["a", "p"]);
  });

  it("filters a bot under the current parent even when that parent is chosen elsewhere", () => {
    const chats = chatsOf([
      chat("b", { parentChatId: "m", role: BOT }),
      chat("m", { parentChatId: "c", role: BOT }),
      chat("c", { role: BOT }),
      chat("z", { role: BOT }),
    ]);
    const choices = new Map<string, ChatChoicePlace>([["m", WORKER_Z]]);

    expect(
      botsToChoose(["c"], chats, choices, null).map(({ chatId }) => chatId),
    ).not.toContain("b");
  });

  it("offers a bot carried out from under a chosen thread", () => {
    const chats = chatsOf([
      chat("x", { role: BOT }),
      chat("t", { role: null }),
      chat("b", { parentChatId: "t", role: BOT }),
    ]);
    const choices = new Map<string, ChatChoicePlace>([["t", THREAD_X]]);

    expect(
      botsToChoose(["x"], chats, choices, null).map(({ chatId }) => chatId),
    ).toContain("b");
  });

  it("filters a bot under a chosen worker, unless the worker has no choice", () => {
    const chats = chatsOf([
      chat("x", { role: BOT }),
      chat("w", { role: null }),
      chat("b", { parentChatId: "w", role: BOT }),
    ]);
    const choices = new Map<string, ChatChoicePlace>([["w", WORKER_X]]);

    expect(
      botsToChoose(["x"], chats, choices, null).map(({ chatId }) => chatId),
    ).toEqual([]);
    expect(
      botsToChoose(["x"], chats, new Map(), null).map(({ chatId }) => chatId),
    ).toEqual(["b"]);
  });

  it("offers a nested bot when the chosen bot above it becomes a root", () => {
    const chats = chatsOf([
      chat("x", { role: BOT }),
      chat("w", { role: null }),
      chat("b", { parentChatId: "w", role: BOT }),
    ]);

    expect(
      botsToChoose(
        ["x"],
        chats,
        new Map<string, ChatChoicePlace>([["w", BOT]]),
        null,
      ).map(({ chatId }) => chatId),
    ).toEqual(["b", "w"]);
  });

  it("removes a grey chat and its dependents when taking the bot choice back", () => {
    const chats = chatsOf([
      chat("grey", { role: null }),
      chat("worker", { parentChatId: "grey", role: null }),
      chat("thread", { parentChatId: "grey", role: null }),
    ]);
    const choices = new Map<string, ChatChoicePlace>([
      ["grey", BOT],
      ["worker", { kind: "agent", botChatId: "grey" }],
      ["thread", { kind: "thread", botChatId: "grey" }],
    ]);

    expect(choicesWith(choices, new Map([["grey", null]]), chats)).toEqual(
      new Map(),
    );
  });

  it("carries a thread and worker when x becomes a worker of z", () => {
    const chats = chatsOf([
      chat("x", { role: BOT }),
      chat("w", { parentChatId: "x", role: { kind: "agent" } }),
      chat("z", { role: BOT }),
      chat("g", { role: null }),
      chat("v", { parentChatId: "z", role: { kind: "agent" } }),
    ]);
    const before = new Map<string, ChatChoicePlace>([
      ["g", THREAD_X],
      ["v", WORKER_X],
    ]);
    const after = choicesWith(before, new Map([["x", WORKER_Z]]), chats);

    expect(after).toEqual(
      new Map<string, ChatChoicePlace>([
        ["x", WORKER_Z],
        ["g", BOT],
      ]),
    );
    expect(placeOf("w", chats, after)).toEqual(WORKER_Z);
    expect(after.has("w")).toBe(false);
  });

  it("keeps a carried worker choice when its migration suggestion differs", () => {
    const chats = chatsOf([
      chat("x", { role: BOT }),
      chat("w", { parentChatId: "x", role: { kind: "agent" } }),
      chat("z", { role: BOT }),
      chat("q", { role: BOT }),
      chat("v", { parentChatId: "q", role: { kind: "agent" } }),
    ]);
    const before = new Map<string, ChatChoicePlace>([["v", WORKER_X]]);

    expect(choicesWith(before, new Map([["x", WORKER_Z]]), chats)).toEqual(
      new Map([
        ["x", WORKER_Z],
        ["v", WORKER_Z],
      ]),
    );
  });

  it("turns a chosen thread into a bot when its bot returns to its suggested worker place", () => {
    const chats = chatsOf([
      chat("x", { role: BOT }),
      chat("w", { parentChatId: "x", role: { kind: "agent" } }),
      chat("g", { role: null }),
    ]);
    const before = new Map<string, ChatChoicePlace>([
      ["w", BOT],
      ["g", { kind: "thread", botChatId: "w" }],
    ]);

    expect(choicesWith(before, new Map([["w", WORKER_X]]), chats)).toEqual(
      new Map([["g", BOT]]),
    );
  });

  it("keeps an old worker place as a choice when its parent is chosen as a bot", () => {
    const chats = chatsOf([
      chat("x", { role: BOT }),
      chat("w", { parentChatId: "x", role: { kind: "agent" } }),
      chat("ww", { parentChatId: "w", role: { kind: "agent" } }),
    ]);
    const choices = new Map<string, ChatChoicePlace>([["w", BOT]]);

    expect(placeOf("ww", chats, choices)).toEqual({
      kind: "agent",
      botChatId: "w",
    });
    expect(choicesWith(choices, new Map([["ww", WORKER_X]]), chats)).toEqual(
      new Map<string, ChatChoicePlace>([
        ["w", BOT],
        ["ww", WORKER_X],
      ]),
    );
  });

  it("carries choices through two presses that move x and then z", () => {
    const chats = chatsOf([
      chat("x", { role: BOT }),
      chat("w", { parentChatId: "x", role: { kind: "agent" } }),
      chat("ww", { parentChatId: "w", role: { kind: "agent" } }),
      chat("z", { role: BOT }),
      chat("q", { role: BOT }),
      chat("h", { role: BOT }),
      chat("g", { role: null }),
      chat("v", { parentChatId: "h", role: { kind: "agent" } }),
    ]);
    const initial = new Map<string, ChatChoicePlace>([
      ["g", THREAD_Z],
      ["v", WORKER_X],
    ]);
    const first = choicesWith(initial, new Map([["x", WORKER_Z]]), chats);
    const second = choicesWith(first, new Map([["z", WORKER_Q]]), chats);

    expect(first).toEqual(
      new Map<string, ChatChoicePlace>([
        ["g", THREAD_Z],
        ["x", WORKER_Z],
        ["v", WORKER_Z],
      ]),
    );
    expect(second).toEqual(
      new Map<string, ChatChoicePlace>([
        ["z", WORKER_Q],
        ["x", WORKER_Q],
        ["v", WORKER_Q],
        ["g", BOT],
      ]),
    );
    expect(placeOf("w", chats, second)).toEqual(WORKER_Q);
    expect(
      choicesWith(
        second,
        new Map<string, ChatChoicePlace>([
          ["z", BOT],
          ["x", WORKER_Z],
          ["v", WORKER_Z],
          ["g", THREAD_Z],
        ]),
        chats,
      ),
    ).toEqual(first);
  });

  it("offers a chosen worker as a bot and excludes a bot chosen elsewhere", () => {
    const chats = chatsOf([
      chat("x", { role: BOT }),
      chat("w", { parentChatId: "x", role: { kind: "agent" } }),
      chat("g", { role: null }),
      chat("thread", {
        parentChatId: "x",
        role: { kind: "thread", botChatId: "x" },
        canChoose: false,
      }),
    ]);
    expect(
      botsToChoose(
        ["g"],
        chats,
        new Map<string, ChatChoicePlace>([
          ["w", BOT],
          ["x", THREAD_Z],
        ]),
        [],
      ).map(({ chatId }) => chatId),
    ).toEqual(["w"]);
    expect(
      botsToChoose(["g"], chats, new Map(), []).map(({ chatId }) => chatId),
    ).toContain("x");
    expect(
      botsToChoose(["g"], chats, new Map<string, ChatChoicePlace>(), []).map(
        ({ chatId }) => chatId,
      ),
    ).not.toContain("w");
  });
  it("offers only editable chats when the answer remains open", () => {
    const chats = chatsOf([
      chat("available", { role: null }),
      chat("locked", { role: null, canChoose: false }),
      chat("certain", { role: BOT, canChoose: false }),
    ]);
    const open = choicesAnswer("open", [], true);
    const closed = choicesAnswer("closed", [], false);

    expect(
      chatsToChoose(chats, open, "owner").map(({ chatId }) => chatId),
    ).toEqual(["available"]);
    expect(
      chatsToChoose(chats, open, "editor").map(({ chatId }) => chatId),
    ).toEqual(["available"]);
    expect(chatsToChoose(chats, open, null)).toEqual([]);
    expect(chatsToChoose(chats, closed, "owner")).toEqual([]);
    expect(chatsToChoose(chats, null, "owner")).toEqual([]);
    expect(
      chatsToChoose(chats, { kind: "none", reason: "not-kept" }, "owner"),
    ).toEqual([]);
  });
});
