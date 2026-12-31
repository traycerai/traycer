import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bot as taskBot,
  thread as taskThread,
  worker as taskWorker,
} from "@/components/task-bots/task-panel/__tests__/task-chat-row-fixture";
import { orderWorkers, workerCounts } from "../worker-index";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
import { workerIndexForTest } from "./worker-index-test-helper";
import {
  heldWorkers,
  workerOutline,
  type OutlineLine,
  type ThreadEntry,
  type WorkerProjection,
} from "../worker-outline";
import type { WorkerIndex } from "../worker-index";
import * as classify from "@/lib/bots-in-tasks/classify-task-chat";
import type { TaskChatRow } from "../task-bots-model";

const HOST = "host-outline";

function indexWorkers(
  chats: readonly TaskChatRow[],
  uncheckedChatIds: readonly string[],
) {
  return workerIndexForTest(chats, uncheckedChatIds, null);
}

afterEach(() => vi.restoreAllMocks());

function bot() {
  return taskBot("bot", {
    hostId: HOST,
    createdAt: 1,
  });
}

function thread(id: string, parentId: string, createdAt: number) {
  return taskThread(id, parentId, {
    hostId: HOST,
    createdAt,
    starterUserId: "viewer",
  });
}

function worker(
  id: string,
  parentId: string,
  createdAt: number,
  archivedAt: number | null,
) {
  return taskWorker(id, parentId, {
    hostId: HOST,
    createdAt,
    archivedAt,
  });
}

function projection(
  rows: WorkerIndex,
  showArchived: boolean,
): WorkerProjection {
  return {
    index: rows,
    order: emptyOrder(rows),
    pages: new Map([
      ["bot", { open: true, limit: 50, extra: null }],
      ["thread", { open: true, limit: 50, extra: null }],
    ]),
    held: new Map(),
    showArchived,
    ordering: null,
  };
}

function emptyOrder(index: WorkerIndex) {
  return orderWorkers(
    index,
    {
      failures: new Map(),
      needs: new Map(),
      activity: { working: new Set(), turn: new Set() },
    },
    null,
  );
}

function lineIds<T>(lines: readonly OutlineLine<T>[]) {
  return lines.map((line) => {
    switch (line.kind) {
      case "worker":
        return `worker:${line.worker.chat.id}`;
      case "thread":
        return `thread:${line.id}`;
      case "divider":
        return "divider";
      case "more":
        return `more:${line.parentId}:${line.count}`;
    }
  });
}

describe("workerOutline", () => {
  it("keeps live threads, the archived divider, archived and appended threads before the bot's workers", () => {
    const index = indexWorkers(
      [
        bot(),
        thread("live-thread", "bot", 2),
        { ...thread("archived-thread", "bot", 3), archivedAt: 10 },
        worker("bot-worker", "bot", 4, null),
      ],
      [],
    );
    const entries: ThreadEntry<{ id: string }>[] = [
      {
        kind: "thread",
        depth: 1,
        id: "live-thread",
        thread: { id: "live-thread" },
      },
      { kind: "divider", depth: 1 },
      {
        kind: "thread",
        depth: 1,
        id: "archived-thread",
        thread: { id: "archived-thread" },
      },
      {
        kind: "thread",
        depth: 1,
        id: "cloud-thread",
        thread: { id: "cloud-thread" },
      },
    ];
    const result = workerOutline("bot", entries, {
      ...projection(index, true),
      pages: new Map([["bot", { open: true, limit: 50, extra: null }]]),
    });

    expect(lineIds(result.lines)).toEqual([
      "thread:live-thread",
      "divider",
      "thread:archived-thread",
      "thread:cloud-thread",
      "worker:bot-worker",
    ]);
    expect(result.lines.find((line) => line.kind === "divider")?.rails).toEqual(
      [1],
    );
  });

  it("keeps a thread before the bot's workers and its own workers below the thread", () => {
    const index = indexWorkers(
      [
        bot(),
        thread("thread", "bot", 2),
        worker("bot-worker", "bot", 3, null),
        worker("thread-worker", "thread", 4, null),
      ],
      [],
    );
    const threads: ThreadEntry<{ id: string }>[] = [
      { kind: "thread", depth: 1, id: "thread", thread: { id: "thread" } },
    ];

    expect(
      lineIds(workerOutline("bot", threads, projection(index, false)).lines),
    ).toEqual(["thread:thread", "worker:thread-worker", "worker:bot-worker"]);
  });

  it("keeps a failed leaf and its archived starter path in the outline with archive hidden", () => {
    const index = indexWorkers(
      [
        bot(),
        worker("archived-starter", "bot", 2, 9),
        worker("failed-leaf", "archived-starter", 3, null),
      ],
      [],
    );
    const order = orderWorkers(
      index,
      {
        failures: new Map([[chatFailureKey(HOST, "failed-leaf"), true]]),
        needs: new Map(),
        activity: { working: new Set(), turn: new Set() },
      },
      null,
    );
    const result = workerOutline("bot", [], {
      ...projection(index, false),
      order,
      pages: new Map([
        ["bot", { open: true, limit: 50, extra: null }],
        ["archived-starter", { open: true, limit: 50, extra: null }],
      ]),
    });

    expect(lineIds(result.lines)).toEqual([
      "worker:archived-starter",
      "worker:failed-leaf",
    ]);
  });

  it("places a failed descendant's kept sibling among live siblings ahead of an interleaved archived sibling", () => {
    const index = indexWorkers(
      [
        bot(),
        worker("older-live", "bot", 2, null),
        worker("quiet-archived", "bot", 3, 20),
        worker("kept-archived", "bot", 4, 10),
        worker("failed-descendant", "kept-archived", 5, null),
      ],
      [],
    );
    const order = orderWorkers(
      index,
      {
        failures: new Map([[chatFailureKey(HOST, "failed-descendant"), true]]),
        needs: new Map(),
        activity: { working: new Set(), turn: new Set() },
      },
      null,
    );
    const result = workerOutline("bot", [], {
      ...projection(index, false),
      order,
      pages: new Map([
        ["bot", { open: true, limit: 50, extra: null }],
        ["kept-archived", { open: true, limit: 50, extra: null }],
      ]),
    });

    expect(lineIds(result.lines)).toEqual([
      "worker:kept-archived",
      "worker:failed-descendant",
      "worker:older-live",
    ]);
    expect(workerCounts(order, "bot")).toEqual({
      failed: 1,
      asking: 0,
      working: 0,
    });

    const withArchived = workerOutline("bot", [], {
      ...projection(index, true),
      order,
      pages: new Map([
        ["bot", { open: true, limit: 50, extra: null }],
        ["kept-archived", { open: true, limit: 50, extra: null }],
      ]),
    });
    expect(lineIds(withArchived.lines)).toEqual([
      "worker:kept-archived",
      "worker:failed-descendant",
      "worker:older-live",
      "worker:quiet-archived",
    ]);
  });

  it("keeps competing subthreads ahead of their thread's workers", () => {
    const index = indexWorkers(
      [
        bot(),
        thread("thread", "bot", 2),
        { ...thread("subthread", "thread", 3), threadOf: "bot" },
        worker("thread-worker", "thread", 4, null),
        worker("subthread-worker", "subthread", 5, null),
      ],
      [],
    );
    const entries: ThreadEntry<{ id: string }>[] = [
      { kind: "thread", depth: 1, id: "thread", thread: { id: "thread" } },
      {
        kind: "thread",
        depth: 2,
        id: "subthread",
        thread: { id: "subthread" },
      },
    ];

    expect(
      lineIds(
        workerOutline("bot", entries, {
          ...projection(index, false),
          pages: new Map([
            ["bot", { open: true, limit: 50, extra: null }],
            ["thread", { open: true, limit: 50, extra: null }],
            ["subthread", { open: true, limit: 50, extra: null }],
          ]),
        }).lines,
      ),
    ).toEqual([
      "thread:thread",
      "thread:subthread",
      "worker:subthread-worker",
      "worker:thread-worker",
    ]);
  });

  it("starts the workers of a thread closed while the bot starts open", () => {
    const index = indexWorkers(
      [
        bot(),
        thread("thread", "bot", 2),
        worker("thread-worker", "thread", 3, null),
        worker("bot-worker", "bot", 4, null),
      ],
      [],
    );
    const result = workerOutline(
      "bot",
      [{ kind: "thread", depth: 1, id: "thread", thread: { id: "thread" } }],
      { ...projection(index, false), pages: new Map() },
    );

    expect(lineIds(result.lines)).toEqual([
      "thread:thread",
      "worker:bot-worker",
    ]);
    expect(result.folds.get("bot")?.open).toBe(true);
    expect(result.folds.get("thread")?.open).toBe(false);
  });

  it("leaves a closed row's thread visible while omitting its workers", () => {
    const index = indexWorkers(
      [bot(), thread("thread", "bot", 2), worker("bot-worker", "bot", 3, null)],
      [],
    );
    const closed = {
      ...projection(index, false),
      pages: new Map([["bot", { open: false, limit: 50, extra: null }]]),
    };

    expect(
      lineIds(
        workerOutline(
          "bot",
          [
            {
              kind: "thread",
              depth: 1,
              id: "thread",
              thread: { id: "thread" },
            },
          ],
          closed,
        ).lines,
      ),
    ).toEqual(["thread:thread"]);
  });

  it("keeps a worker's own workers closed until that worker's arrow is opened", () => {
    const index = indexWorkers(
      [
        bot(),
        worker("parent-worker", "bot", 2, null),
        worker("child-worker", "parent-worker", 3, null),
      ],
      [],
    );
    const threads: ThreadEntry<{ id: string }>[] = [];
    const closed = workerOutline("bot", threads, {
      ...projection(index, false),
      pages: new Map([["bot", { open: true, limit: 50, extra: null }]]),
    });
    expect(lineIds(closed.lines)).toEqual(["worker:parent-worker"]);

    const open = workerOutline("bot", threads, {
      ...projection(index, false),
      pages: new Map([
        ["bot", { open: true, limit: 50, extra: null }],
        ["parent-worker", { open: true, limit: 50, extra: null }],
      ]),
    });
    expect(lineIds(open.lines)).toEqual([
      "worker:parent-worker",
      "worker:child-worker",
    ]);
  });

  it("shows archived workers after live workers only when archived rows are included", () => {
    const index = indexWorkers(
      [bot(), worker("live", "bot", 1, null), worker("archived", "bot", 2, 10)],
      [],
    );
    const liveOnly = projection(index, false);
    const withArchived = {
      ...projection(index, true),
      pages: new Map([["bot", { open: true, limit: 50, extra: null }]]),
    };

    expect(lineIds(workerOutline("bot", [], liveOnly).lines)).toEqual([
      "worker:live",
    ]);
    expect(lineIds(workerOutline("bot", [], withArchived).lines)).toEqual([
      "worker:live",
      "worker:archived",
    ]);
  });

  it("does not change a stored row state when archived workers are shown", () => {
    const index = indexWorkers(
      [bot(), worker("live", "bot", 1, null), worker("archived", "bot", 2, 10)],
      [],
    );
    const pages = new Map([["bot", { open: false, limit: 50, extra: null }]]);
    const hidden = workerOutline("bot", [], {
      ...projection(index, false),
      pages,
    });
    const shown = workerOutline("bot", [], {
      ...projection(index, true),
      pages,
    });

    expect(hidden.folds.get("bot")?.open).toBe(false);
    expect(shown.folds.get("bot")?.open).toBe(false);
    expect(hidden.lines).toEqual([]);
    expect(shown.lines).toEqual([]);
  });

  it("holds a far worker and its parent chain open without opening the bot's other workers", () => {
    const index = indexWorkers(
      [
        bot(),
        thread("thread", "bot", 1),
        worker("A", "thread", 2, null),
        worker("B", "A", 3, null),
        worker("C", "B", 4, null),
        worker("other", "bot", 5, null),
      ],
      [],
    );
    const front = index.workers.get("C");
    if (!front) throw new Error("missing worker C");
    const input = {
      ...projection(index, false),
      pages: new Map([["bot", { open: false, limit: 50, extra: null }]]),
      held: heldWorkers(index, front),
    };
    const threadEntries: ThreadEntry<{ id: string }>[] = [
      { kind: "thread", depth: 1, id: "thread", thread: { id: "thread" } },
    ];
    const result = workerOutline("bot", threadEntries, input);

    expect(
      [...result.folds.values()].map((fold) => [fold.id, fold.open, fold.held]),
    ).toEqual([
      ["bot", false, false],
      ["thread", true, true],
      ["A", true, true],
      ["B", true, true],
    ]);
    expect(lineIds(result.lines)).toEqual([
      "thread:thread",
      "worker:A",
      "worker:B",
      "worker:C",
    ]);
  });

  it("keeps a collapsed held path for the front chat and closes it after another chat comes forward", () => {
    const index = indexWorkers(
      [
        bot(),
        thread("thread", "bot", 1),
        worker("held-worker", "thread", 2, null),
        worker("other-worker", "bot", 3, null),
      ],
      [],
    );
    const threads: ThreadEntry<{ id: string }>[] = [
      { kind: "thread", depth: 1, id: "thread", thread: { id: "thread" } },
    ];
    const collapsedPages = new Map([
      ["bot", { open: false, limit: 50, extra: null }],
      ["thread", { open: false, limit: 50, extra: null }],
    ]);
    const front = index.workers.get("held-worker");
    if (!front) throw new Error("missing held worker");
    const held = workerOutline("bot", threads, {
      ...projection(index, false),
      pages: collapsedPages,
      held: heldWorkers(index, front),
    });
    expect(lineIds(held.lines)).toEqual([
      "thread:thread",
      "worker:held-worker",
    ]);
    expect(held.folds.get("thread")?.held).toBe(true);

    const released = workerOutline("bot", threads, {
      ...projection(index, false),
      pages: collapsedPages,
      held: heldWorkers(index, undefined),
    });
    expect(lineIds(released.lines)).toEqual(["thread:thread"]);
    expect(released.folds.get("thread")?.open).toBe(false);
  });

  it("shows 50 workers, then the exact remainder, and returns to the first page after closing", () => {
    const fifty = indexWorkers(
      [
        bot(),
        ...Array.from({ length: 50 }, (_, at) =>
          worker(`f${at}`, "bot", at + 2, null),
        ),
      ],
      [],
    );
    const startsOpen = workerOutline("bot", [], {
      ...projection(fifty, false),
      pages: new Map(),
    });
    expect(
      startsOpen.lines.filter((line) => line.kind === "worker"),
    ).toHaveLength(50);
    expect(startsOpen.lines.some((line) => line.kind === "more")).toBe(false);

    const chats = [
      bot(),
      ...Array.from({ length: 51 }, (_, at) =>
        worker(`w${at}`, "bot", at + 2, null),
      ),
    ];
    const index = indexWorkers(chats, []);
    const closed = workerOutline("bot", [], {
      ...projection(index, false),
      pages: new Map(),
    });
    expect(closed.lines).toEqual([]);

    const first = workerOutline("bot", [], {
      ...projection(index, false),
      pages: new Map([["bot", { open: true, limit: 50, extra: null }]]),
    });
    expect(first.lines.filter((line) => line.kind === "worker")).toHaveLength(
      50,
    );
    expect(lineIds(first.lines).at(-1)).toBe("more:bot:1");

    const more = first.lines.find((line) => line.kind === "more");
    if (!more) throw new Error("missing show-more line");
    expect(more.count).toBe(1);
    expect(more.added()).toHaveLength(1);
    const expanded = workerOutline("bot", [], {
      ...projection(index, false),
      pages: new Map([["bot", more.page]]),
    });
    expect(
      expanded.lines.filter((line) => line.kind === "worker"),
    ).toHaveLength(51);
    expect(expanded.lines.some((line) => line.kind === "more")).toBe(false);

    const closedAgainPages = new Map([
      ["bot", { open: false, limit: 50, extra: null }],
    ]);
    const closedAgain = workerOutline("bot", [], {
      ...projection(index, false),
      pages: closedAgainPages,
    });
    expect(closedAgain.lines).toEqual([]);
    closedAgainPages.set("bot", { open: true, limit: 50, extra: null });
    const reopened = workerOutline("bot", [], {
      ...projection(index, false),
      pages: closedAgainPages,
    });
    expect(
      reopened.lines.filter((line) => line.kind === "worker"),
    ).toHaveLength(50);
    expect(lineIds(reopened.lines).at(-1)).toBe("more:bot:1");
  });

  it("adds 50 from 101 workers while preserving the held 75th worker once", () => {
    const chats = [
      bot(),
      ...Array.from({ length: 101 }, (_, at) =>
        worker(`w${at}`, "bot", at + 2, null),
      ),
    ];
    const index = indexWorkers(chats, []);
    const order = emptyOrder(index);
    const front = index.workers.get("w26");
    if (!front) throw new Error("missing 75th worker");
    const first = workerOutline("bot", [], {
      index,
      order,
      pages: new Map([["bot", { open: true, limit: 50, extra: null }]]),
      held: heldWorkers(index, front),
      showArchived: false,
      ordering: null,
    });
    const more = first.lines.find((line) => line.kind === "more");
    if (!more) throw new Error("missing show-more line");

    expect(more.count).toBe(50);
    expect(more.added()).toHaveLength(50);
    const expanded = workerOutline("bot", [], {
      index,
      order,
      pages: new Map([["bot", more.page]]),
      held: heldWorkers(index, front),
      showArchived: false,
      ordering: null,
    });
    const ids = expanded.lines
      .filter((line) => line.kind === "worker")
      .map((line) => line.worker.chat.id);
    expect(ids).toHaveLength(101);
    expect(new Set(ids).size).toBe(101);
    expect(ids).toContain("w26");
  });

  it("keeps a held worker whose parent is beyond that parent's first page", () => {
    const index = indexWorkers(
      [
        bot(),
        ...Array.from({ length: 51 }, (_, at) =>
          worker(
            `parent-${String(at).padStart(2, "0")}`,
            "bot",
            100 - at,
            null,
          ),
        ),
        worker("child-of-last-parent", "parent-50", 101, null),
      ],
      [],
    );
    const front = index.workers.get("child-of-last-parent");
    if (!front) throw new Error("missing held child worker");
    const result = workerOutline("bot", [], {
      index,
      order: emptyOrder(index),
      pages: new Map([["bot", { open: true, limit: 50, extra: null }]]),
      held: heldWorkers(index, front),
      showArchived: false,
      ordering: null,
    });
    const ids = result.lines
      .filter((line) => line.kind === "worker")
      .map((line) => line.worker.chat.id);

    expect(ids.filter((id) => id === "parent-50")).toHaveLength(1);
    expect(ids.filter((id) => id === "child-of-last-parent")).toHaveLength(1);
    expect(ids.indexOf("child-of-last-parent")).toBeGreaterThan(
      ids.indexOf("parent-50"),
    );
  });

  it("visits only emitted workers in warm closed, 50-row and held projections", () => {
    let rowReads = 0;
    const chats: TaskChatRow[] = [bot(), thread("thread", "bot", 1)];
    for (let at = 0; at < 2000; at += 1) {
      const row = taskWorker(`w${at}`, "bot", {
        createdAt: at + 2,
        hostId: HOST,
      });
      chats.push({
        ...row,
        get id() {
          rowReads += 1;
          return row.id;
        },
      });
    }
    chats.push(
      taskWorker("thread-worker", "thread", { createdAt: 5000, hostId: HOST }),
    );
    const classifySpy = vi.spyOn(classify, "classifyTaskChat");
    const index = indexWorkers(chats, []);
    expect(classifySpy).toHaveBeenCalledTimes(chats.length);
    let childReads = 0;
    const trackedChildren = new Map(
      [...index.children].map(([parentId, ids]) => [
        parentId,
        new Proxy([...ids], {
          get(target, property, receiver): unknown {
            if (typeof property === "string" && /^\d+$/.test(property))
              childReads += 1;
            return Reflect.get(target, property, receiver);
          },
        }),
      ]),
    );
    const measuredIndex: WorkerIndex = { ...index, children: trackedChildren };
    const order = emptyOrder(measuredIndex);
    rowReads = 0;
    const threadEntries: ThreadEntry<{ id: string }>[] = [
      { kind: "thread", depth: 1, id: "thread", thread: { id: "thread" } },
    ];
    const closed = workerOutline("bot", threadEntries, {
      index: measuredIndex,
      order,
      pages: new Map([["thread", { open: true, limit: 50, extra: null }]]),
      held: new Map(),
      showArchived: false,
      ordering: null,
    });
    expect(closed.lines.map((line) => line.kind)).toEqual(["thread", "worker"]);
    expect(rowReads).toBeLessThanOrEqual(
      closed.lines.length + closed.folds.size,
    );
    expect(classifySpy).toHaveBeenCalledTimes(chats.length);
    expect(childReads).toBeLessThan(60);
    expect(childReads).toBeGreaterThan(0);

    rowReads = 0;
    childReads = 0;
    const firstPage = workerOutline("bot", threadEntries, {
      index: measuredIndex,
      order,
      pages: new Map([
        ["bot", { open: true, limit: 50, extra: null }],
        ["thread", { open: true, limit: 50, extra: null }],
      ]),
      held: new Map(),
      showArchived: false,
      ordering: null,
    });
    expect(
      firstPage.lines.filter((line) => line.kind === "worker"),
    ).toHaveLength(51);
    expect(rowReads).toBeLessThanOrEqual(
      firstPage.lines.length + firstPage.folds.size,
    );
    expect(classifySpy).toHaveBeenCalledTimes(chats.length);
    expect(childReads).toBeLessThan(120);
    expect(childReads).toBeGreaterThan(0);

    childReads = 0;
    workerOutline("bot", threadEntries, {
      index: measuredIndex,
      order,
      pages: new Map(
        ["bot", "thread"].map((id) => [
          id,
          { open: true, limit: 50, extra: null },
        ]),
      ),
      held: new Map(),
      showArchived: true,
      ordering: null,
    });
    expect(childReads).toBeLessThan(120);
    expect(childReads).toBeGreaterThan(0);

    const front = index.workers.get("w0");
    if (!front) throw new Error("missing far worker");
    rowReads = 0;
    childReads = 0;
    const held = heldWorkers(index, front);
    const result = workerOutline("bot", threadEntries, {
      index: measuredIndex,
      order,
      pages: new Map([
        ["bot", { open: true, limit: 50, extra: null }],
        ["thread", { open: true, limit: 50, extra: null }],
      ]),
      held,
      showArchived: false,
      ordering: null,
    });
    expect(held.size).toBeGreaterThan(0);
    expect(result.lines.filter((line) => line.kind === "worker")).toHaveLength(
      52,
    );
    expect(rowReads).toBeLessThanOrEqual(
      result.lines.length + result.folds.size,
    );
    expect(childReads).toBeLessThan(120);
    expect(classifySpy).toHaveBeenCalledTimes(chats.length);
  });
});
