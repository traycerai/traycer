import { describe, expect, it } from "vitest";
import {
  courierWorkerLists,
  NO_WORKER_LISTS,
  type WorkerRows,
} from "@/components/courier/courier-worker-lists";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import {
  EMPTY_EPIC_AGENT_ACTIVITY,
  type EpicAgentActivity,
} from "@/lib/agent-activity";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";

/**
 * A bot's workers as its two lists above the message box read them: working
 * (a turn first, then the background) and failed.
 */

function row(id: string, overrides: Partial<TaskChatRow>): TaskChatRow {
  return {
    id,
    title: id,
    parentId: null,
    parentKind: "none",
    threadOf: null,
    chatKind: "agent",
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

function rowsOf(...chats: TaskChatRow[]): WorkerRows {
  return { chats, harnessIds: new Map() };
}

function activityOf(input: {
  readonly turn: ReadonlyArray<string>;
  readonly background: ReadonlyArray<string>;
}): EpicAgentActivity {
  return {
    ...EMPTY_EPIC_AGENT_ACTIVITY,
    turn: new Set(input.turn),
    working: new Set([...input.turn, ...input.background]),
  };
}

function failing(...keys: ReadonlyArray<readonly [string, string]>) {
  return new Map(keys.map(([host, id]) => [chatFailureKey(host, id), true]));
}

const ids = (list: ReadonlyArray<{ readonly id: string }>) =>
  list.map((worker) => worker.id);

describe("courierWorkerLists", () => {
  it("counts a worker in a turn, one working in the background, and one that failed", () => {
    const lists = courierWorkerLists(
      rowsOf(row("turn", {}), row("bg", {}), row("bad", {}), row("idle", {})),
      activityOf({ turn: ["turn"], background: ["bg"] }),
      failing(["host-a", "bad"]),
    );

    expect(lists.working.map((worker) => [worker.id, worker.activity])).toEqual(
      [
        ["turn", "working"],
        ["bg", "waiting"],
      ],
    );
    expect(ids(lists.failed)).toEqual(["bad"]);
  });

  it("puts a worker that failed and runs again in both lists", () => {
    const lists = courierWorkerLists(
      rowsOf(row("retry", {})),
      activityOf({ turn: ["retry"], background: [] }),
      failing(["host-a", "retry"]),
    );

    expect(ids(lists.working)).toEqual(["retry"]);
    expect(ids(lists.failed)).toEqual(["retry"]);
  });

  it("reads a failure under the worker's own host, and never fails a hostless worker", () => {
    const lists = courierWorkerLists(
      rowsOf(
        row("here", { hostId: "host-a" }),
        row("there", { hostId: "host-b" }),
        row("nowhere", { hostId: null }),
      ),
      EMPTY_EPIC_AGENT_ACTIVITY,
      failing(["host-b", "here"], ["host-a", "nowhere"], ["host-b", "there"]),
    );

    expect(ids(lists.failed)).toEqual(["there"]);
  });

  it("lists Working before Waiting, each newest first, ties by id", () => {
    const lists = courierWorkerLists(
      rowsOf(
        row("w-old", { updatedAt: 1 }),
        row("b-new", { updatedAt: 9 }),
        row("w-new", { updatedAt: 5 }),
        row("w-tie-b", { updatedAt: 3 }),
        row("w-tie-a", { updatedAt: 3 }),
      ),
      activityOf({
        turn: ["w-old", "w-new", "w-tie-b", "w-tie-a"],
        background: ["b-new"],
      }),
      new Map(),
    );

    expect(ids(lists.working)).toEqual([
      "w-new",
      "w-tie-a",
      "w-tie-b",
      "w-old",
      "b-new",
    ]);
  });

  it("lists the failed newest first, ties by id", () => {
    const lists = courierWorkerLists(
      rowsOf(
        row("b", { updatedAt: 4 }),
        row("a", { updatedAt: 4 }),
        row("c", { updatedAt: 8 }),
      ),
      EMPTY_EPIC_AGENT_ACTIVITY,
      failing(["host-a", "a"], ["host-a", "b"], ["host-a", "c"]),
    );

    expect(ids(lists.failed)).toEqual(["c", "a", "b"]);
  });

  it("carries a worker's harness and title and pending move to its row", () => {
    const lists = courierWorkerLists(
      {
        chats: [row("w", { title: "", pendingMove: true })],
        harnessIds: new Map([["w", "claude-code"]]),
      },
      activityOf({ turn: ["w"], background: [] }),
      new Map(),
    );

    expect(lists.working[0]).toMatchObject({
      title: "",
      harnessId: "claude-code",
      pendingMove: true,
    });
  });

  it("answers the one shared empty pair for no workers, and for workers doing nothing", () => {
    expect(
      courierWorkerLists(rowsOf(), EMPTY_EPIC_AGENT_ACTIVITY, new Map()),
    ).toBe(NO_WORKER_LISTS);
    const idle = courierWorkerLists(
      rowsOf(row("w", {})),
      EMPTY_EPIC_AGENT_ACTIVITY,
      new Map(),
    );
    expect(idle.working).toBe(NO_WORKER_LISTS.working);
    expect(idle.failed).toBe(NO_WORKER_LISTS.failed);
  });
});
