import { describe, expect, it } from "vitest";
import { chatWorkerRows, type TaskChatRow } from "../task-bots-model";

/**
 * The workers a bot's or a thread's chat lists above its message box: a bot's
 * are those under it and under its threads, a thread's are its own.
 */

function chat(id: string, overrides: Partial<TaskChatRow>): TaskChatRow {
  return {
    id,
    title: id,
    parentId: null,
    threadOf: null,
    chatKind: null,
    appearance: undefined,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    ownedByViewer: true,
    hostId: "host-a",
    userId: "user-1",
    starterUserId: null,
    pendingMove: false,
    ...overrides,
  };
}

function bot(id: string, overrides: Partial<TaskChatRow>): TaskChatRow {
  return chat(id, { chatKind: "bot", ...overrides });
}

function thread(
  id: string,
  botId: string,
  overrides: Partial<TaskChatRow>,
): TaskChatRow {
  return chat(id, { chatKind: "thread", threadOf: botId, ...overrides });
}

function worker(
  id: string,
  parentId: string,
  overrides: Partial<TaskChatRow>,
): TaskChatRow {
  return chat(id, { chatKind: "agent", parentId, ...overrides });
}

function idsOf(
  chatId: string,
  chats: ReadonlyArray<TaskChatRow>,
): ReadonlyArray<string> {
  return chatWorkerRows({
    chatId,
    chats,
    artifactIds: [],
    uncheckedChatIds: [],
  })
    .map((row) => row.id)
    .sort();
}

describe("chatWorkerRows: a bot's chat", () => {
  it("lists a worker of the bot, and a worker of that worker", () => {
    const chats = [
      bot("bot", {}),
      worker("w1", "bot", {}),
      worker("w2", "w1", {}),
    ];

    expect(idsOf("bot", chats)).toEqual(["w1", "w2"]);
  });

  it("lists a worker under a legacy thread linked by threadOf alone", () => {
    const chats = [
      bot("bot", {}),
      thread("th", "bot", { parentId: null, hostId: null }),
      worker("w1", "th", {}),
    ];

    expect(idsOf("bot", chats)).toEqual(["w1"]);
  });

  it("leaves out workers under a thread with a different known owner and host", () => {
    const chats = [
      bot("bot", {}),
      thread("th", "bot", { parentId: "bot" }),
      thread("other-thread", "bot", {
        parentId: "bot",
        userId: "user-2",
        hostId: "host-b",
      }),
      worker("w1", "th", {}),
      worker("w2", "other-thread", {
        userId: "user-2",
        hostId: "host-b",
      }),
    ];

    expect(idsOf("bot", chats)).toEqual(["w1"]);
  });

  it("lists a worker under a thread linked by both parent and threadOf, once", () => {
    const chats = [
      bot("bot", {}),
      thread("th", "bot", { parentId: "bot" }),
      worker("w1", "th", {}),
      worker("w2", "w1", {}),
    ];

    expect(idsOf("bot", chats)).toEqual(["w1", "w2"]);
  });

  it("leaves out a sibling bot's workers, and a bot under the bot", () => {
    const chats = [
      bot("bot", {}),
      bot("other", {}),
      worker("theirs", "other", {}),
      bot("child-bot", { parentId: "bot" }),
      worker("under-child", "child-bot", {}),
      worker("mine", "bot", {}),
    ];

    expect(idsOf("bot", chats)).toEqual(["mine"]);
  });

  it("drops an archived worker with everything under it, and keeps its sibling", () => {
    const chats = [
      bot("bot", {}),
      worker("gone", "bot", { archivedAt: 5 }),
      worker("under-gone", "gone", {}),
      worker("kept", "bot", {}),
    ];

    expect(idsOf("bot", chats)).toEqual(["kept"]);
  });

  it("leaves out the workers of an archived thread", () => {
    const chats = [
      bot("bot", {}),
      thread("th", "bot", { archivedAt: 5 }),
      worker("w1", "th", {}),
    ];

    expect(idsOf("bot", chats)).toEqual([]);
  });

  it("is empty for an archived bot", () => {
    const chats = [bot("bot", { archivedAt: 5 }), worker("w1", "bot", {})];

    expect(idsOf("bot", chats)).toEqual([]);
  });

  it("is empty for a chat the task does not hold", () => {
    expect(idsOf("missing", [bot("bot", {}), worker("w1", "bot", {})])).toEqual(
      [],
    );
  });

  it("leaves out a worker whose parent the task does not hold", () => {
    const chats = [bot("bot", {}), worker("orphan", "missing-parent", {})];

    expect(idsOf("bot", chats)).toEqual([]);
  });

  it("lists a worker whose chat is still being moved", () => {
    const chats = [
      bot("bot", {}),
      worker("moving", "bot", { pendingMove: true }),
    ];

    expect(idsOf("bot", chats)).toEqual(["moving"]);
  });
});

describe("chatWorkerRows: a thread's chat", () => {
  it("lists that thread's own workers, and theirs, and no other's", () => {
    const chats = [
      bot("bot", {}),
      thread("th", "bot", {}),
      thread("th2", "bot", {}),
      worker("w1", "th", {}),
      worker("w2", "w1", {}),
      worker("w3", "th2", {}),
      worker("w4", "bot", {}),
    ];

    expect(idsOf("th", chats)).toEqual(["w1", "w2"]);
  });

  it("lists them under a thread with an empty title", () => {
    const chats = [
      bot("bot", {}),
      thread("th", "bot", { title: "" }),
      worker("w1", "th", {}),
    ];

    expect(idsOf("th", chats)).toEqual(["w1"]);
  });

  it("is empty for an archived thread", () => {
    const chats = [
      bot("bot", {}),
      thread("th", "bot", { archivedAt: 5 }),
      worker("w1", "th", {}),
    ];

    expect(idsOf("th", chats)).toEqual([]);
  });
});

describe("chatWorkerRows: a chat that is neither", () => {
  it("is empty for a worker's chat and for a plain chat", () => {
    const chats = [
      bot("bot", {}),
      worker("w1", "bot", {}),
      worker("w2", "w1", {}),
      chat("plain", {}),
    ];

    expect(idsOf("w1", chats)).toEqual([]);
    expect(idsOf("plain", chats)).toEqual([]);
  });
});
