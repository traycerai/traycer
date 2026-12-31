import { describe, expect, it } from "vitest";
import {
  bot as taskBot,
  thread as taskThread,
  worker as taskWorker,
} from "@/components/task-bots/task-panel/__tests__/task-chat-row-fixture";
import { workerIndexForTest } from "@/components/task-bots/task-panel/__tests__/worker-index-test-helper";
import {
  botsOrderingWithField,
  inBotsOrdering,
  inBotsOrderingByStart,
  type BotsOrdering,
  type OrderingKeys,
} from "@/lib/bots-in-tasks/bots-ordering";
import type { TaskChatRow } from "../task-bots-model";
import { threadDisplayRows } from "../thread-display-rows";
import { orderWorkers } from "../worker-index";
import { workerOutline, type OutlineLine } from "../worker-outline";

// In Custom's order. "alpha" and "Alpha twin" differ in name only past the
// tie; the two tied rows of each field are named in its expectation.
const ROWS: ReadonlyArray<OrderingKeys> = [
  { title: "delta", createdAt: 2, updatedAt: 3 },
  { title: "bravo", createdAt: 4, updatedAt: 1 },
  { title: "charlie", createdAt: 1, updatedAt: 3 },
  { title: "bravo", createdAt: 2, updatedAt: 4 },
];

/** The rows' places in Custom, in the order `ordering` draws them. */
function places(ordering: BotsOrdering): number[] {
  return inBotsOrdering(ROWS, (row) => row, ordering).map((row) =>
    ROWS.indexOf(row),
  );
}

describe("inBotsOrdering", () => {
  it.each([
    ["updated", "desc", [3, 0, 2, 1]],
    ["updated", "asc", [1, 0, 2, 3]],
    ["created", "desc", [1, 0, 3, 2]],
    ["created", "asc", [2, 0, 3, 1]],
    ["name", "asc", [1, 3, 2, 0]],
    ["name", "desc", [0, 2, 1, 3]],
  ] as const)(
    "sorts by %s %s, ties in Custom's order",
    (field, direction, expected) => {
      expect(places({ field, direction })).toEqual(expected);
    },
  );

  it("leaves Custom's order alone", () => {
    expect(places(null)).toEqual([0, 1, 2, 3]);
  });

  it("starts a sort newest or A to Z, and keeps the direction after", () => {
    expect(botsOrderingWithField(null, "updated").direction).toBe("desc");
    expect(botsOrderingWithField(null, "created").direction).toBe("desc");
    const byName = botsOrderingWithField(null, "name");
    expect(byName).toEqual({ field: "name", direction: "asc" });
    expect(botsOrderingWithField(byName, "created")).toEqual({
      field: "created",
      direction: "asc",
    });
  });
});

function keysOf(row: { readonly chat: TaskChatRow }) {
  return {
    id: row.chat.id,
    title: row.chat.title,
    createdAt: row.chat.createdAt,
    updatedAt: row.chat.updatedAt,
  };
}

function threadUnder(
  id: string,
  originThreadId: string | null,
  createdAt: number,
  title: string,
) {
  return {
    chat: taskThread(id, "bot", { originThreadId, createdAt, title }),
  };
}

describe("threadDisplayRows under a sort", () => {
  it("sorts the siblings at every depth and keeps each branch together", () => {
    // Handed over newest first, as the list has them.
    const threads = [
      threadUnder("z-root", null, 7, "zulu"),
      threadUnder("z-child", "z-root", 6, "yankee"),
      threadUnder("a-child", "z-root", 5, "bravo"),
      threadUnder("z-grandchild", "a-child", 4, "x-ray"),
      threadUnder("a-grandchild", "a-child", 3, "charlie"),
      threadUnder("a-root", null, 2, "alpha"),
    ];
    const byName: BotsOrdering = { field: "name", direction: "asc" };

    expect(
      threadDisplayRows(threads, (siblings) =>
        inBotsOrderingByStart(siblings, keysOf, byName),
      ).map(({ thread, depth }) => [thread.chat.id, depth]),
    ).toEqual([
      ["a-root", 1],
      ["z-root", 1],
      ["a-child", 2],
      ["a-grandchild", 3],
      ["z-grandchild", 3],
      ["z-child", 2],
    ]);
  });

  // Custom puts "old" first here, for the newer thread it started.
  it("breaks a tie by the siblings' own start, not their branch's", () => {
    const threads = [
      threadUnder("old", null, 1, "same"),
      threadUnder("child", "old", 9, "child"),
      threadUnder("new", null, 5, "same"),
    ];

    expect(
      threadDisplayRows(threads, (siblings) =>
        inBotsOrderingByStart(siblings, keysOf, {
          field: "name",
          direction: "asc",
        }),
      ).map(({ thread }) => thread.chat.id),
    ).toEqual(["new", "old", "child"]);
  });

  it("sorts threads none of which started another", () => {
    const threads = [
      threadUnder("z", null, 3, "zulu"),
      threadUnder("a", null, 2, "alpha"),
    ];

    expect(
      threadDisplayRows(threads, (siblings) =>
        inBotsOrderingByStart(siblings, keysOf, {
          field: "name",
          direction: "asc",
        }),
      ).map(({ thread }) => thread.chat.id),
    ).toEqual(["a", "z"]);
  });
});

function worker(id: string, patch: Partial<TaskChatRow>): TaskChatRow {
  return taskWorker(id, "bot", patch);
}

/**
 * The ids of the bot's worker lines under `ordering`, with `needsYou` asking
 * for the person, and the "Show more" line as `more:<count>`.
 */
function workerLines(input: {
  readonly workers: ReadonlyArray<TaskChatRow>;
  readonly ordering: BotsOrdering;
  readonly needsYou: ReadonlyArray<string>;
  readonly limit: number;
}): string[] {
  const chats = [taskBot("bot", {}), ...input.workers];
  const index = workerIndexForTest(chats, [], null);
  const order = orderWorkers(
    index,
    {
      failures: new Map(),
      needs: new Map(input.needsYou.map((id) => [id, true])),
      activity: { working: new Set(), turn: new Set() },
    },
    null,
  );
  const { lines } = workerOutline("bot", [], {
    index,
    order,
    pages: new Map([["bot", { open: true, limit: input.limit, extra: null }]]),
    held: new Map(),
    showArchived: true,
    ordering: input.ordering,
  });
  return lines.map((line: OutlineLine<never>) => {
    if (line.kind === "worker") return line.worker.chat.id;
    if (line.kind === "more") return `more:${line.count}`;
    return line.kind;
  });
}

// Started in the order old, middle, new; "old" asks for the person. The two
// archived ones have the newest and first names, and sort among themselves.
const WORKERS = [
  worker("old", { title: "charlie", createdAt: 1, updatedAt: 30 }),
  worker("middle", { title: "alpha", createdAt: 2, updatedAt: 10 }),
  worker("new", { title: "bravo", createdAt: 3, updatedAt: 20 }),
  worker("gone-early", {
    title: "aardvark",
    createdAt: 9,
    updatedAt: 90,
    archivedAt: 50,
  }),
  worker("gone-late", {
    title: "zebra",
    createdAt: 8,
    updatedAt: 80,
    archivedAt: 40,
  }),
];

describe("a bot's workers under a sort", () => {
  it("lists them need you first, then newest started, in Custom", () => {
    expect(
      workerLines({
        workers: WORKERS,
        ordering: null,
        needsYou: ["old"],
        limit: 50,
      }),
    ).toEqual(["old", "new", "middle", "gone-early", "gone-late"]);
  });

  // "old" asks for the person and takes its sorted place.
  it.each([
    ["updated", "desc", ["old", "new", "middle", "gone-early", "gone-late"]],
    ["updated", "asc", ["middle", "new", "old", "gone-late", "gone-early"]],
    ["created", "desc", ["new", "middle", "old", "gone-early", "gone-late"]],
    ["created", "asc", ["old", "middle", "new", "gone-late", "gone-early"]],
    ["name", "asc", ["middle", "new", "old", "gone-early", "gone-late"]],
    ["name", "desc", ["old", "new", "middle", "gone-late", "gone-early"]],
  ] as const)(
    "sorts by %s %s, archived after live",
    (field, direction, expected) => {
      expect(
        workerLines({
          workers: WORKERS,
          ordering: { field, direction },
          needsYou: ["old"],
          limit: 50,
        }),
      ).toEqual(expected);
    },
  );

  // Its worker asks for the person, so the archived "alpha" is still listed.
  it("sorts a listed archived worker with the live ones", () => {
    expect(
      workerLines({
        workers: [
          worker("bravo", { title: "bravo" }),
          worker("alpha", { title: "alpha", archivedAt: 5 }),
          taskWorker("child", "alpha", {}),
          worker("aaa", { title: "aaa", archivedAt: 5 }),
        ],
        ordering: { field: "name", direction: "asc" },
        needsYou: ["child"],
        limit: 50,
      }),
    ).toEqual(["alpha", "bravo", "aaa"]);
  });

  // Not by Custom's need-you grouping.
  it("breaks a tie by newest started, then id", () => {
    expect(
      workerLines({
        workers: [
          worker("asking", { title: "same", createdAt: 0 }),
          worker("twin-b", { title: "same", createdAt: 1 }),
          worker("newer", { title: "same", createdAt: 2 }),
          worker("twin-a", { title: "same", createdAt: 1 }),
        ],
        ordering: { field: "name", direction: "asc" },
        needsYou: ["asking"],
        limit: 50,
      }),
    ).toEqual(["newer", "twin-a", "twin-b", "asking"]);
  });

  it("sorts an untitled worker by the name its row shows", () => {
    expect(
      workerLines({
        workers: [
          worker("zebra", { title: "zebra" }),
          worker("untitled", { title: "" }),
          worker("alpha", { title: "alpha" }),
        ],
        ordering: { field: "name", direction: "asc" },
        needsYou: [],
        limit: 50,
      }),
    ).toEqual(["alpha", "untitled", "zebra"]);
  });

  it("pages the sorted list", () => {
    // Named against their start order, so the page is the other end of it.
    const many = Array.from({ length: 60 }, (_unused, at) => {
      const number = String(at).padStart(2, "0");
      return worker(`w${number}`, { title: number, createdAt: at });
    });

    expect(
      workerLines({
        workers: many,
        ordering: { field: "name", direction: "asc" },
        needsYou: [],
        limit: 50,
      }),
    ).toEqual([...many.slice(0, 50).map((row) => row.id), "more:10"]);
  });
});
