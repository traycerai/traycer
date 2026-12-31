import { describe, expect, it } from "vitest";
import { courierWorkerLists } from "@/components/courier/courier-worker-lists";
import {
  chatWorkerRows,
  workersByRow,
  type TaskChatRow,
} from "../task-bots-model";
import { bot, chat, thread, worker } from "./task-chat-row-fixture";

/**
 * The workers a bot's or a thread's chat lists above its message box: a bot's
 * are those under it and under its threads, a thread's are its own.
 */

function idsOf(
  chatId: string,
  chats: ReadonlyArray<TaskChatRow>,
): ReadonlyArray<string> {
  return chatWorkerRows({
    chatId,
    chats,
    uncheckedChatIds: [],
  })
    .map((row) => row.id)
    .sort();
}

function workingIds(
  chatId: string,
  chats: ReadonlyArray<TaskChatRow>,
): ReadonlyArray<string> {
  const candidates = chatWorkerRows({ chatId, chats, uncheckedChatIds: [] });
  const activeIds = new Set(
    chats.filter((row) => row.chatKind === "agent").map((row) => row.id),
  );
  return courierWorkerLists(
    { chats: candidates, harnessIds: new Map() },
    { working: activeIds, turn: activeIds },
    new Map(),
  ).working.map((row) => row.id);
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

  it("lists a worker under a thread linked to the bot by threadOf alone", () => {
    const chats = [
      bot("bot", {}),
      thread("th", "bot", { parentId: null }),
      worker("w1", "th", {}),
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

  it("keeps unarchived descendants of an archived worker, but drops that worker", () => {
    const chats = [
      bot("bot", {}),
      worker("gone", "bot", { archivedAt: 5 }),
      worker("under-gone", "gone", {}),
      worker("kept", "bot", {}),
    ];

    expect(idsOf("bot", chats)).toEqual(["kept", "under-gone"]);
  });

  it("lists workers of an archived thread", () => {
    const chats = [
      bot("bot", {}),
      thread("th", "bot", { archivedAt: 5 }),
      worker("w1", "th", {}),
    ];

    expect(idsOf("bot", chats)).toEqual(["w1"]);
  });

  it.each([
    ["live", null],
    ["archived", 5],
  ] as const)(
    "lists workers from %s threads on another host only for the matching bot owner",
    (_state, archivedAt) => {
      const chats = [
        bot("bot", { hostId: "host-b", userId: "bot-owner" }),
        thread("foreign", "bot", {
          parentId: "bot",
          archivedAt,
          hostId: "host-a",
          userId: "other-owner",
        }),
        worker("w1", "foreign", { userId: "other-owner" }),
        thread("same-owner", "bot", {
          parentId: "bot",
          archivedAt,
          hostId: "host-a",
          userId: "bot-owner",
        }),
        worker("w2", "same-owner", { userId: "bot-owner" }),
      ];

      expect(workingIds("bot", chats)).toEqual(["w2"]);
      expect(workingIds("foreign", chats)).toEqual(["w1"]);
    },
  );

  it("returns a repeated projected worker once, so its working count is one", () => {
    const chats = [
      bot("bot", {}),
      worker("w1", "bot", {}),
      worker("w1", "bot", {}),
    ];
    const candidates = chatWorkerRows({
      chatId: "bot",
      chats,
      uncheckedChatIds: [],
    });

    expect(candidates).toHaveLength(1);
    expect(workingIds("bot", chats)).toEqual(["w1"]);
  });

  it("lists workers for an archived bot", () => {
    const chats = [bot("bot", { archivedAt: 5 }), worker("w1", "bot", {})];

    expect(idsOf("bot", chats)).toEqual(["w1"]);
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

  it("lists workers for an archived thread", () => {
    const chats = [
      bot("bot", {}),
      thread("th", "bot", { archivedAt: 5 }),
      worker("w1", "th", {}),
    ];

    expect(idsOf("th", chats)).toEqual(["w1"]);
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

describe("workersByRow", () => {
  function listed(
    rowIds: ReadonlyArray<string>,
    chats: ReadonlyArray<TaskChatRow>,
  ) {
    return Object.fromEntries(
      [...workersByRow({ rowIds, chats, uncheckedChatIds: [] })].map(
        ([rowId, { live, archived }]) => [
          rowId,
          {
            live: live.map((row) => row.id),
            archived: archived.map((row) => row.id),
          },
        ],
      ),
    );
  }

  it("lists each row's own workers at any depth, oldest first, each followed by its own", () => {
    const chats = [
      bot("bot", {}),
      thread("th", "bot", { parentId: "bot" }),
      worker("late", "bot", { createdAt: 30 }),
      worker("early", "bot", { createdAt: 10 }),
      worker("under-early", "early", { createdAt: 40 }),
      worker("deeper", "under-early", { createdAt: 50 }),
      worker("of-thread", "th", { createdAt: 20 }),
    ];

    expect(listed(["bot", "th"], chats)).toEqual({
      bot: {
        live: ["early", "under-early", "deeper", "late"],
        archived: [],
      },
      th: { live: ["of-thread"], archived: [] },
    });
  });

  it("lists an archived worker and everything under it as archived, most recent first", () => {
    const chats = [
      bot("bot", {}),
      worker("archived-first", "bot", { archivedAt: 100 }),
      worker("archived-last", "bot", { archivedAt: 300 }),
      worker("under-archived", "archived-first", { updatedAt: 200 }),
      worker("kept", "bot", {}),
    ];

    expect(listed(["bot"], chats)).toEqual({
      bot: {
        live: ["kept"],
        archived: ["archived-last", "under-archived", "archived-first"],
      },
    });
  });
});
