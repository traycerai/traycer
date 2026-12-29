import { describe, expect, it } from "vitest";
import { EXAMPLE_PAIRS } from "@/components/migration-lesson/before-now-example";
import {
  archivedChats,
  beforeNowPairs,
  chatWithAllUnder,
  chatsOfPairs,
  countChats,
  nowCounts,
  chatsWithName,
  pairsWithChats,
  type BeforeNowChat,
  type BeforeNowPair,
} from "@/components/migration-lesson/before-now-pairs";

function chat(
  id: string,
  kind: BeforeNowChat["kind"],
  wasUnder: string | null,
): BeforeNowChat {
  return {
    id,
    name: id,
    appearance: null,
    wasUnder,
    kind,
    isUnder: wasUnder,
    threadOf: null,
    isNew: false,
    isArchived: false,
  };
}

function placedChat(
  id: string,
  kind: BeforeNowChat["kind"],
  wasUnder: string | null,
  isUnder: string | null,
): BeforeNowChat {
  return { ...chat(id, kind, wasUnder), isUnder };
}

function thread(
  id: string,
  wasUnder: string | null,
  isUnder: string | null,
  threadOf: string | null,
): BeforeNowChat {
  return { ...placedChat(id, "thread", wasUnder, isUnder), threadOf };
}

function namedChat(
  id: string,
  kind: BeforeNowChat["kind"],
  wasUnder: string | null,
  name: string,
): BeforeNowChat {
  return { ...chat(id, kind, wasUnder), name };
}

function shape(list: readonly BeforeNowChat[]) {
  return summarize(beforeNowPairs(list));
}

function summarize(pairs: readonly BeforeNowPair[]) {
  return pairs.map((pair) => ({
    id: pair.id,
    before: pair.before.map(({ chat: row, depth }) => [row.id, depth]),
    now: pair.now.map(({ top, threads, workers }) => ({
      top: top.id,
      threads: threads.map(({ chat: row, depth }) => [row.id, depth]),
      workers: workers.map(({ chat: row, depth }) => [row.id, depth]),
    })),
    movedUnder: pair.movedUnder?.id ?? null,
  }));
}

describe("beforeNowPairs", () => {
  it("keeps a search match that exists only on Now", () => {
    const newChat = { ...chat("new-chat", "bot", null), isNew: true };
    const pairs = beforeNowPairs([chat("old-chat", "bot", null), newChat]);
    const found = pairsWithChats(
      pairs,
      new Set(
        chatsWithName(chatsOfPairs(pairs), "new-chat", new Set()).map(
          ({ id }) => id,
        ),
      ),
    );

    expect(
      found.flatMap(({ before }) => before.map(({ chat: row }) => row.id)),
    ).toEqual([]);
    expect(found.flatMap(({ now }) => now.map(({ top }) => top.id))).toEqual([
      "new-chat",
    ]);
  });

  it("returns a chat and every chat under it at any depth, or nothing for an unknown id", () => {
    const groups = beforeNowPairs([
      chat("bot", "bot", null),
      chat("worker", "worker", "bot"),
      chat("nested", "worker", "worker"),
      chat("deeper", "worker", "nested"),
      chat("other", "worker", "bot"),
    ]).flatMap(({ now }) => now);

    expect(chatWithAllUnder(groups, "worker").map(({ id }) => id)).toEqual([
      "worker",
      "nested",
      "deeper",
    ]);
    expect(chatWithAllUnder(groups, "missing")).toEqual([]);
  });

  it("groups the nine example chats into two bots and three workers under the first", () => {
    expect(summarize(EXAMPLE_PAIRS)).toEqual([
      {
        id: "plan",
        before: [
          ["plan", 0],
          ["handler", 1],
          ["tests", 2],
          ["cart", 1],
          ["btw", 1],
        ],
        now: [
          {
            top: "plan",
            threads: [],
            workers: [
              ["handler", 0],
              ["tests", 1],
              ["cart", 0],
            ],
          },
          { top: "btw", threads: [], workers: [] },
        ],
        movedUnder: null,
      },
      {
        id: "checkout",
        before: [
          ["checkout", 0],
          ["review", 1],
        ],
        now: [{ top: "checkout", threads: [], workers: [["review", 0]] }],
        movedUnder: null,
      },
      {
        id: "load",
        before: [["load", 0]],
        now: [{ top: "load", threads: [], workers: [] }],
        movedUnder: null,
      },
      {
        id: "refund",
        before: [["refund", 0]],
        now: [{ top: "refund", threads: [], workers: [] }],
        movedUnder: null,
      },
    ]);
    const before = EXAMPLE_PAIRS.flatMap((pair) => pair.before).map(
      ({ chat: row }) => row.id,
    );
    const now = EXAMPLE_PAIRS.flatMap((pair) => pair.now).flatMap(
      ({ top, threads, workers }) => [
        top.id,
        ...threads.map(({ chat: row }) => row.id),
        ...workers.map(({ chat: row }) => row.id),
      ],
    );
    expect(before).toHaveLength(9);
    expect(now).toHaveLength(9);
    expect(new Set(before).size).toBe(9);
    expect(new Set(now).size).toBe(9);
  });

  it("keeps same-named chats in distinct groups by id", () => {
    const pairs = beforeNowPairs([
      namedChat("a", "bot", null, "Same name"),
      chat("a-worker", "worker", "a"),
      namedChat("b", "bot", null, "Same name"),
      chat("b-worker", "worker", "b"),
    ]);
    expect(
      pairs.map((pair) => [
        pair.id,
        pair.before.map(({ chat: row }) => row.id),
      ]),
    ).toEqual([
      ["a", ["a", "a-worker"]],
      ["b", ["b", "b-worker"]],
    ]);
    expect(pairs.map((pair) => pair.now.map(({ top }) => top.id))).toEqual([
      ["a"],
      ["b"],
    ]);
  });

  it("cuts missing and self upper links while drawing each chat once", () => {
    expect(
      shape([
        chat("missing-upper", "worker", "absent"),
        chat("self", "worker", "self"),
      ]),
    ).toEqual([
      {
        id: "missing-upper",
        before: [["missing-upper", 0]],
        now: [{ top: "missing-upper", threads: [], workers: [] }],
        movedUnder: null,
      },
      {
        id: "self",
        before: [["self", 0]],
        now: [{ top: "self", threads: [], workers: [] }],
        movedUnder: null,
      },
    ]);
  });

  it("cuts a self link on Now without moving the chat out of its old pair", () => {
    expect(
      shape([
        chat("bot", "bot", null),
        placedChat("self", "worker", "bot", "self"),
      ]),
    ).toEqual([
      {
        id: "bot",
        before: [
          ["bot", 0],
          ["self", 1],
        ],
        now: [
          { top: "bot", threads: [], workers: [] },
          { top: "self", threads: [], workers: [] },
        ],
        movedUnder: null,
      },
    ]);
  });

  it("cuts a two chat before circle but keeps its hanging chat under A", () => {
    expect(
      shape([
        chat("a", "worker", "b"),
        chat("b", "worker", "a"),
        chat("c", "worker", "a"),
      ]),
    ).toEqual([
      {
        id: "a",
        before: [
          ["a", 0],
          ["c", 1],
        ],
        now: [{ top: "a", threads: [], workers: [["c", 0]] }],
        movedUnder: null,
      },
      {
        id: "b",
        before: [["b", 0]],
        now: [{ top: "b", threads: [], workers: [] }],
        movedUnder: null,
      },
    ]);
  });

  it("cuts a three chat before circle and keeps the fourth chat under A", () => {
    expect(
      shape([
        placedChat("a", "worker", "b", null),
        placedChat("b", "worker", "c", null),
        placedChat("c", "worker", "a", null),
        chat("d", "worker", "a"),
      ]),
    ).toEqual([
      {
        id: "a",
        before: [
          ["a", 0],
          ["d", 1],
        ],
        now: [{ top: "a", threads: [], workers: [["d", 0]] }],
        movedUnder: null,
      },
      {
        id: "b",
        before: [["b", 0]],
        now: [{ top: "b", threads: [], workers: [] }],
        movedUnder: null,
      },
      {
        id: "c",
        before: [["c", 0]],
        now: [{ top: "c", threads: [], workers: [] }],
        movedUnder: null,
      },
    ]);
  });

  it("cuts a circle only on Now without splitting the old pair", () => {
    expect(
      shape([
        chat("bot", "bot", null),
        placedChat("a", "worker", "bot", "b"),
        placedChat("b", "worker", "a", "a"),
        placedChat("c", "worker", "a", "a"),
      ]),
    ).toEqual([
      {
        id: "bot",
        before: [
          ["bot", 0],
          ["a", 1],
          ["b", 2],
          ["c", 2],
        ],
        now: [
          { top: "bot", threads: [], workers: [] },
          { top: "a", threads: [], workers: [["c", 0]] },
          { top: "b", threads: [], workers: [] },
        ],
        movedUnder: null,
      },
    ]);
  });

  it("puts a bot at the top even when it carries an old upper chat", () => {
    expect(
      shape([chat("old", "worker", null), chat("bot", "bot", "old")]),
    ).toEqual([
      {
        id: "old",
        before: [
          ["old", 0],
          ["bot", 1],
        ],
        now: [
          { top: "old", threads: [], workers: [] },
          { top: "bot", threads: [], workers: [] },
        ],
        movedUnder: null,
      },
    ]);
  });

  it("places a thread with a missing upper thread under its bot and counts workers once", () => {
    expect(
      shape([
        chat("old", "worker", null),
        chat("bot", "bot", "old"),
        thread("thread", "old", "gone", "bot"),
        chat("worker", "worker", "thread"),
      ]),
    ).toEqual([
      {
        id: "old",
        before: [
          ["old", 0],
          ["bot", 1],
          ["thread", 1],
          ["worker", 2],
        ],
        now: [
          { top: "old", threads: [], workers: [] },
          { top: "bot", threads: [["thread", 0]], workers: [["worker", 0]] },
        ],
        movedUnder: null,
      },
    ]);
  });

  it("places a thread with a missing upper under its bot from another old pair", () => {
    expect(
      shape([
        thread("old-thread-root", null, "missing", "bot"),
        chat("worker", "worker", "old-thread-root"),
        chat("bot", "bot", null),
      ]),
    ).toEqual([
      {
        id: "old-thread-root",
        before: [
          ["old-thread-root", 0],
          ["worker", 1],
        ],
        now: [],
        movedUnder: "bot",
      },
      {
        id: "bot",
        before: [["bot", 0]],
        now: [
          {
            top: "bot",
            threads: [["old-thread-root", 0]],
            workers: [["worker", 0]],
          },
        ],
        movedUnder: null,
      },
    ]);
  });

  it("shows one moved line when a pair's chats all move elsewhere", () => {
    expect(
      shape([
        placedChat("old-top", "worker", null, "new-bot"),
        chat("new-bot", "bot", null),
      ]),
    ).toEqual([
      {
        id: "old-top",
        before: [["old-top", 0]],
        now: [],
        movedUnder: "new-bot",
      },
      {
        id: "new-bot",
        before: [["new-bot", 0]],
        now: [{ top: "new-bot", threads: [], workers: [["old-top", 0]] }],
        movedUnder: null,
      },
    ]);
  });

  it("counts nested workers for their bot and keeps nested threads one step in", () => {
    const pairs = beforeNowPairs([
      chat("bot", "bot", null),
      thread("thread", "bot", "bot", "bot"),
      thread("nested-thread", "thread", "thread", "bot"),
      chat("worker", "worker", "bot"),
      chat("worker-worker", "worker", "worker"),
      chat("thread-worker", "worker", "nested-thread"),
    ]);
    expect(pairs[0]?.now).toMatchObject([
      {
        top: { id: "bot" },
        threads: [
          { chat: { id: "thread" }, depth: 0 },
          { chat: { id: "nested-thread" }, depth: 1 },
        ],
        workers: [
          { chat: { id: "thread-worker" }, depth: 0 },
          { chat: { id: "worker" }, depth: 0 },
          { chat: { id: "worker-worker" }, depth: 1 },
        ],
      },
    ]);
    expect(nowCounts(pairs)).toBe("1 bot, 2 threads, 3 workers");
  });

  it("keeps a thread under a worker in Now's worker rows and count", () => {
    const pairs = beforeNowPairs([
      chat("bot", "bot", null),
      chat("worker", "worker", "bot"),
      thread("thread", "worker", "worker", "bot"),
      chat("nested-worker", "worker", "thread"),
    ]);
    expect(pairs[0]?.now).toMatchObject([
      {
        top: { id: "bot" },
        threads: [],
        workers: [
          { chat: { id: "worker" }, depth: 0 },
          { chat: { id: "thread" }, depth: 1 },
          { chat: { id: "nested-worker" }, depth: 2 },
        ],
      },
    ]);
    expect(nowCounts(pairs)).toBe("1 bot, 1 thread, 2 workers");
  });

  it("puts a worker under the bot it names even when that bot came from another old group", () => {
    expect(
      shape([
        chat("old-a", "bot", null),
        placedChat("old-b", "worker", null, "bot-b"),
        chat("bot-b", "bot", null),
      ]),
    ).toEqual([
      {
        id: "old-a",
        before: [["old-a", 0]],
        now: [{ top: "old-a", threads: [], workers: [] }],
        movedUnder: null,
      },
      { id: "old-b", before: [["old-b", 0]], now: [], movedUnder: "bot-b" },
      {
        id: "bot-b",
        before: [["bot-b", 0]],
        now: [{ top: "bot-b", threads: [], workers: [["old-b", 0]] }],
        movedUnder: null,
      },
    ]);
  });

  it("keeps an archived parent grey without counting it or its live worker as archived", () => {
    const chats = [
      { ...chat("archived-parent", "bot", null), isArchived: true },
      placedChat("live-worker", "worker", "archived-parent", "archived-parent"),
    ];
    const pairs = beforeNowPairs(chats);

    expect(pairs[0]?.before.map(({ chat: row }) => row.id)).toEqual([
      "archived-parent",
      "live-worker",
    ]);
    expect(pairs[0]?.now[0]?.top.isArchived).toBe(true);
    expect(pairs[0]?.now[0]?.workers.map(({ chat: row }) => row.id)).toEqual([
      "live-worker",
    ]);
    expect(countChats(pairs[0]?.before ?? [])).toBe(1);
    expect(nowCounts(pairs)).toBe("1 worker");
    expect(archivedChats(chats, pairs)).toEqual({ before: 0, now: 0 });
  });
});
