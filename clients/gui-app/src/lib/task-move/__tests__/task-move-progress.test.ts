import { describe, expect, it } from "vitest";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { taskMoveResponseSchema } from "@traycer/protocol/host/epic/task-move-cloud";
import {
  buildTaskMoveMovingModel,
  canCancelTaskMove,
  type TaskMoveSurroundings,
} from "@/lib/task-move/task-move-progress";

const MOVE_ID = "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f";

function move(overrides: Partial<TaskMove>): TaskMove {
  return {
    moveId: MOVE_ID,
    from: { kind: "personal", userId: "user-me" },
    to: { kind: "team", environmentId: "env-acme" },
    targetHostId: "host-box",
    state: "preparing",
    endReason: null,
    chats: [],
    folders: [],
    ...overrides,
  };
}

const SURROUNDINGS: TaskMoveSurroundings = {
  toName: "Acme Platform",
  agentTitles: new Map([
    ["busy", "Refactor retry loop"],
    ["idle", "Write the incident summary"],
  ]),
  agentHosts: new Map([
    ["busy", "host-laptop"],
    ["idle", "host-mini"],
  ]),
  busyChatIds: new Set(["busy"]),
  hostLabels: new Map([
    ["host-laptop", "MacBook Pro"],
    ["host-mini", "Mac mini"],
    ["host-box", "build-box-01"],
  ]),
  names: new Map([["env-north", "Northwind"]]),
  viewer: { userId: "user-me", adminOfEnvironmentIds: new Set(["env-north"]) },
  plan: null,
};

function statuses(target: TaskMove): ReadonlyArray<string> {
  return buildTaskMoveMovingModel(target, SURROUNDINGS).rows.map(
    (row) => `${row.title}: ${row.status}${row.canStop ? " +stop" : ""}`,
  );
}

describe("the moving dialog's status words", () => {
  it("says each agent's step, with Stop now only for a turn that holds the move", () => {
    const target = move({
      chats: [
        { chatId: "busy", state: "pending" },
        { chatId: "idle", state: "pending" },
        { chatId: "c", state: "copied" },
        { chatId: "d", state: "adopted" },
      ],
    });
    expect(statuses(target)).toEqual([
      "Refactor retry loop: Finishing its turn +stop",
      "Write the incident summary: Waiting",
      "Agent: Moving",
      "Agent: Moved",
    ]);
    // Taken in by the target before the owner changes: arrived, and the
    // move can still be cancelled.
    const model = buildTaskMoveMovingModel(target, SURROUNDINGS);
    expect(model.moved).toBe(1);
    expect(model.canCancel).toBe(true);
  });

  it("only finishes once the owner changed: arrived agents count, no Cancel", () => {
    const model = buildTaskMoveMovingModel(
      move({
        state: "committed",
        chats: [
          { chatId: "busy", state: "rekeyed" },
          { chatId: "idle", state: "adopted" },
        ],
      }),
      SURROUNDINGS,
    );
    expect(model.moved).toBe(2);
    expect(model.finishing).toBe(true);
    expect(model.canCancel).toBe(false);
  });

  it("reads a step a newer server added as moving, not as a failure", () => {
    const parsed = taskMoveResponseSchema.parse({
      move: { ...move({}), chats: [{ chatId: "idle", state: "teleporting" }] },
    }).move;
    if (parsed === null) throw new Error("expected a move");
    const model = buildTaskMoveMovingModel(
      { ...parsed, state: "unknown" },
      SURROUNDINGS,
    );
    expect(model.rows.map((row) => row.status)).toEqual(["Moving"]);
    expect(model.description).toBe("Moving…");
    expect(model.canCancel).toBe(false);
  });

  it("names where each agent went back while a cancel puts things back", () => {
    expect(
      statuses(
        move({
          state: "rolling_back",
          chats: [
            { chatId: "busy", state: "pending" },
            { chatId: "idle", state: "copied" },
          ],
        }),
      ),
    ).toEqual([
      "Refactor retry loop: Back on MacBook Pro",
      "Write the incident summary: Back on Mac mini",
    ]);
  });
});

describe("who may cancel a move", () => {
  it.each([
    ["the owner who started it, before the owner changed", move({}), true],
    ["after the owner changed", move({ state: "committed" }), false],
    [
      "someone else on a person's task",
      move({ from: { kind: "personal", userId: "user-other" } }),
      false,
    ],
    [
      "an Admin of the team it leaves",
      move({ from: { kind: "team", environmentId: "env-north" } }),
      true,
    ],
    [
      "a member who is no Admin of the team it leaves",
      move({ from: { kind: "team", environmentId: "env-south" } }),
      false,
    ],
  ] as const)("%s", (_name, target, allowed) => {
    expect(canCancelTaskMove(target, SURROUNDINGS.viewer)).toBe(allowed);
    expect(buildTaskMoveMovingModel(target, SURROUNDINGS).canCancel).toBe(
      allowed,
    );
  });
});
