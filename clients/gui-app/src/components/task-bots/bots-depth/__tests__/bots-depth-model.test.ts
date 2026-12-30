import { describe, expect, it } from "vitest";
import {
  depthLane,
  depthRows,
  drawingBox,
  filteredWorkers,
  laneDepths,
  rowTree,
  sortedWorkers,
  treeWorkers,
  workerBranches,
  workerStateOf,
  DRAWN_WORKERS,
  type ListedWorker,
  type WorkerBranch,
} from "@/components/task-bots/bots-depth/bots-depth-model";
import {
  summarizeTaskBots,
  workersByRow,
  type TaskChatRow,
} from "@/components/task-bots/task-panel/task-bots-model";
import {
  bot,
  thread,
  worker,
} from "@/components/task-bots/task-panel/__tests__/task-chat-row-fixture";
import {
  EMPTY_EPIC_AGENT_ACTIVITY,
  type EpicAgentActivity,
} from "@/lib/agent-activity";
import { censusOf } from "@/lib/bots-in-tasks/classify-task-chat";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";

function rowsOf(chats: ReadonlyArray<TaskChatRow>) {
  return depthRows(
    summarizeTaskBots({
      chats,
      census: censusOf({
        chatIds: chats.map((row) => row.id),
        uncheckedChatIds: [],
      }),
      activity: EMPTY_EPIC_AGENT_ACTIVITY,
      needsYou: new Map(),
      failures: new Map(),
    }),
  );
}

/**
 * A bot with two threads, the first of which has a thread started from it, and
 * a second bot. The threads' update order is the reverse of their start order.
 */
const TREE: ReadonlyArray<TaskChatRow> = [
  bot("bot", { createdAt: 1 }),
  thread("first", "bot", { createdAt: 30, updatedAt: 1 }),
  thread("branch", "bot", {
    createdAt: 20,
    updatedAt: 2,
    originThreadId: "first",
  }),
  thread("second", "bot", { createdAt: 10, updatedAt: 3 }),
  bot("other", { createdAt: 2 }),
];

describe("depthRows", () => {
  it("stacks each bot and its nested threads, newest started first, with an elbow from the parent or the sibling above", () => {
    const { rows, height } = rowsOf(TREE);

    expect(
      rows.map(({ id, level, parentId, top, height: tall, elbowFrom }) => ({
        id,
        level,
        parentId,
        top,
        height: tall,
        elbowFrom,
      })),
    ).toEqual([
      {
        id: "bot",
        level: 0,
        parentId: null,
        top: 30,
        height: 44,
        elbowFrom: null,
      },
      {
        id: "first",
        level: 1,
        parentId: "bot",
        top: 74,
        height: 28,
        elbowFrom: 65,
      },
      {
        id: "branch",
        level: 2,
        parentId: "first",
        top: 102,
        height: 28,
        elbowFrom: 97,
      },
      {
        id: "second",
        level: 1,
        parentId: "bot",
        top: 130,
        height: 28,
        elbowFrom: 88,
      },
      {
        id: "other",
        level: 0,
        parentId: null,
        top: 158,
        height: 44,
        elbowFrom: null,
      },
    ]);
    expect(height).toBe(210);
  });
});

describe("rowTree", () => {
  it("keeps a row with everything drawn under it and nothing beside it", () => {
    const { rows } = rowsOf(TREE);
    const ids = (rowId: string) => rowTree(rows, rowId).map((row) => row.id);

    expect(ids("bot")).toEqual(["bot", "first", "branch", "second"]);
    expect(ids("first")).toEqual(["first", "branch"]);
  });
});

describe("workerStateOf", () => {
  it("reads a failure before a turn, a turn before background work, else idle", () => {
    const activity: EpicAgentActivity = {
      turn: new Set(["failed", "working"]),
      working: new Set(["failed", "working", "waiting"]),
    };
    const failures = new Map([[chatFailureKey("host-a", "failed"), true]]);
    const stateOf = (id: string) =>
      workerStateOf(worker(id, "bot", {}), activity, failures);

    expect(["failed", "working", "waiting", "quiet"].map(stateOf)).toEqual([
      "failed",
      "working",
      "waiting",
      "idle",
    ]);
  });
});

function workerList(count: number): ReadonlyArray<TaskChatRow> {
  return Array.from({ length: count }, (_unused, index) =>
    worker(`w${index}`, "bot", {}),
  );
}

describe("depthLane", () => {
  it("draws the first workers one by one and counts the rest and the archived", () => {
    const live = workerList(DRAWN_WORKERS + 3);

    expect(depthLane({ live, archived: workerList(2) })).toEqual({
      drawn: live.slice(0, DRAWN_WORKERS),
      more: 3,
      archived: 2,
    });
  });
});

describe("laneDepths", () => {
  it("makes an opened lane deeper than the same lane at rest", () => {
    const lane = { drawn: workerList(2), more: 3, archived: 4 };

    expect(laneDepths(lane, true).total).toBeGreaterThan(
      laneDepths(lane, false).total,
    );
  });

  it("deepens an archived block with its count, far less than in proportion", () => {
    const depthFor = (archived: number) =>
      laneDepths({ drawn: [], more: 0, archived }, false).archived;

    expect(depthFor(500)).toBeGreaterThan(depthFor(10));
    expect(depthFor(500)).toBeLessThan(depthFor(10) * 5);
  });
});

describe("drawingBox", () => {
  it("moves the drawing down just far enough for the lane reaching highest", () => {
    const flat = drawingBox(200, []);
    const deep = drawingBox(200, [
      { top: 30, depth: 300 },
      { top: 150, depth: 340 },
    ]);

    // A lane's far end rises half its depth above its row's top.
    expect(flat.lift).toBe(0);
    expect(deep.lift).toBe(120);
    expect(deep.height - flat.height).toBe(120);
    expect(deep.width).toBeGreaterThan(flat.width);
  });
});

const WORKERS: ReadonlyArray<TaskChatRow> = [
  ...TREE,
  worker("bot-live", "bot", { title: "Fix Login" }),
  worker("bot-archived", "bot", { title: "Old login", archivedAt: 100 }),
  worker("thread-live", "first", { title: "" }),
  worker("thread-archived", "first", { title: "Docs", archivedAt: 200 }),
];

function listedWorkers(): ReadonlyArray<ListedWorker> {
  const tree = rowTree(rowsOf(WORKERS).rows, "bot");
  return treeWorkers(
    tree,
    workersByRow({
      rowIds: tree.map((row) => row.id),
      chats: WORKERS,
      uncheckedChatIds: [],
    }),
  );
}

describe("treeWorkers", () => {
  it("lists live workers in row order, then archived ones by when they were archived", () => {
    expect(
      listedWorkers().map(({ chat, title, row, archived }) => [
        chat.id,
        title,
        row.id,
        archived,
      ]),
    ).toEqual([
      ["bot-live", "Fix Login", "bot", false],
      ["thread-live", "Untitled worker", "first", false],
      ["thread-archived", "Docs", "first", true],
      ["bot-archived", "Old login", "bot", true],
    ]);
  });
});

describe("workerBranches", () => {
  it("puts each worker under the one that started it, and an archived one started by a live one at the top", () => {
    const chats = [
      bot("bot", {}),
      worker("lead", "bot", { createdAt: 1 }),
      worker("helper", "lead", { createdAt: 2 }),
      worker("done", "lead", { createdAt: 3, archivedAt: 10 }),
      worker("done-helper", "done", { createdAt: 4, archivedAt: 20 }),
      worker("solo", "bot", { createdAt: 5 }),
    ];
    const row = rowsOf(chats).rows[0];
    const own = workersByRow({
      rowIds: [row.id],
      chats,
      uncheckedChatIds: [],
    }).get(row.id);
    const outline = (branches: ReadonlyArray<WorkerBranch>): string =>
      branches
        .map(({ worker: { chat }, workers }) =>
          workers.length === 0 ? chat.id : `${chat.id}(${outline(workers)})`,
        )
        .join(" ");

    expect(outline(workerBranches(row, own?.live ?? [], false))).toBe(
      "lead(helper) solo",
    );
    expect(outline(workerBranches(row, own?.archived ?? [], true))).toBe(
      "done(done-helper)",
    );
  });
});

describe("sortedWorkers", () => {
  it("orders by last active time, an archived worker's being when it was archived, or by name, case aside", () => {
    const [row] = rowsOf(TREE).rows;
    const listed = [
      worker("stale", "bot", { title: "beta", updatedAt: 50 }),
      worker("fresh", "bot", { title: "Gamma", updatedAt: 300 }),
      worker("late", "bot", {
        title: "Alpha",
        updatedAt: 10,
        archivedAt: 200,
      }),
      worker("early", "bot", {
        title: "alpha",
        updatedAt: 400,
        archivedAt: 100,
      }),
    ].map((chat) => ({
      chat,
      title: chat.title,
      row,
      archived: chat.archivedAt !== null,
    }));
    const idsBy = (sort: "recent" | "name") =>
      sortedWorkers(listed, sort).map((entry) => entry.chat.id);

    expect(idsBy("recent")).toEqual(["fresh", "late", "early", "stale"]);
    // "Alpha" and "alpha" are equal here, so they stay as they came in.
    expect(idsBy("name")).toEqual(["late", "early", "stale", "fresh"]);
  });
});

describe("filteredWorkers", () => {
  const idsOf = (workers: ReadonlyArray<ListedWorker>) =>
    workers.map((entry) => entry.chat.id);

  it("keeps all, only live or only archived workers", () => {
    const listed = listedWorkers();

    expect(idsOf(filteredWorkers(listed, "all", ""))).toEqual(idsOf(listed));
    expect(idsOf(filteredWorkers(listed, "active", ""))).toEqual([
      "bot-live",
      "thread-live",
    ]);
    expect(idsOf(filteredWorkers(listed, "archived", ""))).toEqual([
      "thread-archived",
      "bot-archived",
    ]);
  });

  it("searches names without regard to case or surrounding space", () => {
    expect(idsOf(filteredWorkers(listedWorkers(), "all", "  LOGIN "))).toEqual([
      "bot-live",
      "bot-archived",
    ]);
  });
});
