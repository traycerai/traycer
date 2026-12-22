import { describe, expect, it } from "vitest";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { baseMove, surroundingsOf } from "./task-move-fixtures";
import {
  buildTaskMoveMovingModel,
  taskMoveEndedLine,
  taskMoveFreezes,
  taskMoveHiddenLine,
  taskMoveRequestLine,
} from "../task-move-progress";

const savedAppearance: ChatAppearance = {
  mark: { kind: "mascot", shape: "fox" },
  color: "coral",
};

const surroundings = surroundingsOf({
  toName: "Acme Platform",
  agentTitles: new Map([
    ["active", "Refactor retry loop"],
    ["ready", "Write incident summary"],
  ]),
  agentAppearances: new Map([["active", savedAppearance]]),
  busyChatIds: new Set(["active"]),
  names: new Map([
    ["user-dana", "Dana Lee"],
    ["user-me", "Mira Patel"],
    ["env-acme", "Acme Platform"],
  ]),
});

describe("task move progress", () => {
  it("uses concise statuses, chat counts, and saved agent appearances", () => {
    const model = buildTaskMoveMovingModel(
      baseMove({
        chats: [
          { chatId: "active", state: "pending", sourceHostId: null },
          { chatId: "ready", state: "copied", sourceHostId: null },
        ],
      }),
      surroundings,
    );
    expect(model.rows.map((row) => row.status)).toEqual([
      "Finishing turn",
      "Ready",
    ]);
    expect(model.rows[0]?.canStop).toBe(true);
    expect(model.rows[0]?.appearance).toEqual(savedAppearance);
    expect(model.moved).toBe(1);
    expect(model.total).toBe(2);
    expect(taskMoveHiddenLine(model)).toBe(
      "Moving to Acme Platform · 1 of 2 chats",
    );
  });

  it("reports the finishing phase after the owner changed", () => {
    const model = buildTaskMoveMovingModel(
      baseMove({
        state: "committed",
        chats: [{ chatId: "active", state: "rekeyed", sourceHostId: null }],
      }),
      surroundings,
    );
    expect(model.finishing).toBe(true);
    expect(model.canCancel).toBe(false);
    expect(model.moved).toBe(1);
  });

  it("freezes only active moves without an end reason", () => {
    expect(taskMoveFreezes(baseMove({ state: "preparing" }))).toBe(true);
    expect(
      taskMoveFreezes(baseMove({ state: "done", endReason: "moved" })),
    ).toBe(false);
    expect(taskMoveFreezes(null)).toBe(false);
    expect(taskMoveFreezes(baseMove({ state: "rolling_back" }))).toBe(true);
  });

  it("shows the recipient request line with the sender's display name", () => {
    const line = taskMoveRequestLine(
      baseMove({
        from: { kind: "team", environmentId: "env-acme" },
        to: { kind: "personal", userId: "user-me" },
        targetHostId: null,
        state: "requested",
        requestedByUserId: "user-dana",
        expiresAt: null,
      }),
      surroundings,
      Date.now(),
    );
    expect(line).toEqual(
      expect.objectContaining({
        line: "Dana Lee asked you to take over this task from Acme Platform",
        action: "open",
      }),
    );
  });

  it("uses concise terminal notices", () => {
    expect(
      taskMoveEndedLine(baseMove({ endReason: "cancelled" }), "Acme"),
    ).toBe("Move cancelled. Everything is back as it was.");
  });
});
