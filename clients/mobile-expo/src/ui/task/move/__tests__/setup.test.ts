import "../../__tests__/storage";
import {
  baseMove,
  MOVE_ID,
} from "@/lib/task-move/__tests__/task-move-fixtures";
import {
  taskMoveSetupRecordKey,
  useTaskMoveSetupStore,
  type TaskMoveSetupRecord,
} from "@/stores/task-move/task-move-setup-store";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { afterEach, describe, expect, it } from "vitest";
import { findSetup, settleSetup } from "../setup-state";

const PAUSED: TaskMove["pausedThreads"] = [
  { chatId: "chat-1", provider: "unknown", scopeLabel: null },
];

function record(moveId: string, updatedAt: number): TaskMoveSetupRecord {
  return {
    userId: "user-me",
    taskId: "task-1",
    moveId,
    destinationKind: "team",
    destinationEnvironmentId: "env-acme",
    destinationLabel: "Acme",
    targetHostId: "host-box",
    targetHostLabel: "build-box-01",
    targetIsSandbox: false,
    snapshot: { movingBots: [], secrets: [], mcpServers: [] },
    pausedThreads: [],
    landed: true,
    dismissed: false,
    updatedAt,
  };
}

function keyOf(moveId: string) {
  return taskMoveSetupRecordKey("user-me", "task-1", moveId);
}

function find(
  move: TaskMove | null,
  records: readonly TaskMoveSetupRecord[],
  dismissed: readonly string[],
) {
  return findSetup({
    userId: "user-me",
    taskId: "task-1",
    move,
    records: new Map(records.map((item) => [keyOf(item.moveId), item])),
    dismissedKeys: new Set(dismissed.map(keyOf)),
  });
}

const moved = baseMove({
  state: "done",
  endReason: "moved",
  pausedThreads: PAUSED,
});

describe("findSetup", () => {
  it.each(["preparing", "requested"] as const)(
    "shows nothing while a move is %s",
    (state) => {
      expect(find(baseMove({ state }), [record("older", 1)], [])).toBeNull();
    },
  );

  it("gives a finished move's paused threads with no record of it", () => {
    expect(find(moved, [record("older", 1)], [])).toEqual({
      moveId: MOVE_ID,
      record: null,
      paused: PAUSED,
    });
  });

  it("shows nothing for a dismissed move", () => {
    expect(find(moved, [], [MOVE_ID])).toBeNull();
  });

  it("falls back to the newest landed record with no move known", () => {
    const newest = record("newest", 2);
    expect(find(null, [newest, record("older", 1)], [])).toEqual({
      moveId: "newest",
      record: newest,
      paused: [],
    });
  });
});

describe("settleSetup", () => {
  afterEach(() => {
    useTaskMoveSetupStore.setState(useTaskMoveSetupStore.getInitialState());
    localStorage.clear();
  });

  function keep(userId: string) {
    // `saveRecord` starts it as not landed, whatever the fixture says.
    useTaskMoveSetupStore
      .getState()
      .saveRecord({ ...record(MOVE_ID, 0), userId });
  }

  function shown() {
    const { records, dismissedKeys } = useTaskMoveSetupStore.getState();
    return findSetup({
      userId: "user-me",
      taskId: "task-1",
      move: null,
      records,
      dismissedKeys,
    });
  }

  it("lets a kept record show once its move is done", () => {
    keep("user-me");
    expect(shown()).toBeNull();
    settleSetup("user-me", "task-1", moved);
    expect(shown()).toMatchObject({ moveId: MOVE_ID, paused: PAUSED });
  });

  it("drops the record of a cancelled move", () => {
    keep("user-me");
    settleSetup("user-me", "task-1", baseMove({ state: "cancelled" }));
    expect(useTaskMoveSetupStore.getState().records.size).toBe(0);
  });

  it("does nothing without a signed-in person", () => {
    keep("");
    const { records } = useTaskMoveSetupStore.getState();
    settleSetup("", "task-1", baseMove({ state: "cancelled" }));
    expect(useTaskMoveSetupStore.getState().records).toBe(records);
  });
});
