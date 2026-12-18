import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  epicMoveNudgeV10,
  epicMoveSourceFactsV10,
} from "@traycer/protocol/host/epic/task-move";
import {
  taskMoveRequestRequestSchema,
  taskMoveResponseSchema,
  taskMoveStartRequestSchema,
} from "@traycer/protocol/host/epic/task-move-cloud";

const MOVE_ID = "6f1c2a4e-8d3b-4c5a-9e7f-0a1b2c3d4e5f";

describe("task move host methods", () => {
  it.each([
    ["epic.move.sourceFacts", epicMoveSourceFactsV10],
    ["epic.move.nudge", epicMoveNudgeV10],
  ] as const)(
    "registers %s as optional 1.0, off the released floor",
    (method, contract) => {
      const entry = hostRpcRegistry[method];
      expect(entry.degrade).toEqual({ kind: "unsupported" });
      expect(entry[1].latestMinor).toBe(0);
      expect(entry[1].versions[0].contract).toBe(contract);
      expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);
    },
  );
});

describe("task move cloud routes", () => {
  it("refuses a start whose move id is not a uuid, so a repeat cannot be a second move", () => {
    const start = {
      taskId: "task-1",
      plan: {
        to: { kind: "team", environmentId: "env-1" },
        targetHostId: "host-2",
        privateChatIds: [],
        leaveChatIds: [],
        folders: [],
        bringUnpushedWork: true,
      },
    };
    expect(
      taskMoveStartRequestSchema.safeParse({ ...start, moveId: MOVE_ID })
        .success,
    ).toBe(true);
    expect(
      taskMoveStartRequestSchema.safeParse({ ...start, moveId: "move-1" })
        .success,
    ).toBe(false);
  });

  it("refuses a move request aimed at a team instead of a person", () => {
    expect(
      taskMoveRequestRequestSchema.safeParse({
        taskId: "task-1",
        moveId: MOVE_ID,
        to: { kind: "team", environmentId: "env-2" },
      }).success,
    ).toBe(false);
  });

  it("reads a state and an end reason a newer server added as unknown", () => {
    const answer = taskMoveResponseSchema.parse({
      move: {
        moveId: MOVE_ID,
        from: { kind: "personal", userId: "user-1" },
        to: { kind: "team", environmentId: "env-1" },
        targetHostId: "host-2",
        state: "paused",
        endReason: "superseded",
        chats: [],
        folders: [],
      },
    });
    expect(answer.move?.state).toBe("unknown");
    expect(answer.move?.endReason).toBe("unknown");
  });
});
