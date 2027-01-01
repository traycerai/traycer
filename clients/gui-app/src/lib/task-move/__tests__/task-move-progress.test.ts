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

  const request = baseMove({
    from: { kind: "team", environmentId: "env-acme" },
    to: { kind: "personal", userId: "user-me" },
    targetHostId: null,
    state: "requested",
    requestedByUserId: "user-dana",
    expiresAt: new Date(2027, 0, 9, 12).getTime(),
  });

  it.each([
    [
      "user-dana",
      "cancel",
      "Mira Patel has until 9 January to accept this task.",
      "Mira Patel",
    ],
    [
      "user-me",
      "open",
      "Dana Lee wants to move “Checkout” to you. You have until 9 January to accept.",
      "You",
    ],
    [
      "user-other",
      null,
      "Mira Patel has until 9 January to accept this task.",
      "Mira Patel",
    ],
  ] as const)(
    "shows the deadline and the right actions to %s, then who keeps the task",
    (userId, action, line, recipient) => {
      const context = {
        ...surroundings,
        viewer: {
          userId,
          adminOfEnvironmentIds: new Set(
            userId === "user-dana" ? ["env-acme"] : [],
          ),
        },
      };
      expect(taskMoveRequestLine(request, context, "Checkout")).toEqual({
        line,
        action,
        teamName: "Acme Platform",
      });
      const ended = {
        ...request,
        state: "cancelled",
        expiresAt: null,
      } as const;
      expect(
        taskMoveRequestLine(
          { ...ended, endReason: "declined" },
          context,
          "Checkout",
        ),
      ).toMatchObject({
        line: `${recipient} declined. “Checkout” stays with Acme Platform.`,
        action: "closed",
      });
      expect(
        taskMoveRequestLine(
          { ...ended, endReason: "expired" },
          context,
          "Checkout",
        ),
      ).toMatchObject({
        line: "The request expired. “Checkout” stays with Acme Platform.",
        action: "closed",
      });
    },
  );

  it("offers to resume a Personal move without asking its owner to accept", () => {
    expect(
      taskMoveRequestLine(
        { ...request, requestedByUserId: "user-me" },
        surroundings,
        "Checkout",
      ),
    ).toMatchObject({ action: "open", line: "Move to Personal" });
  });

  it("does not claim a member declined when the requester is hidden", () => {
    expect(
      taskMoveRequestLine(
        {
          ...request,
          state: "cancelled",
          endReason: "declined",
          requestedByUserId: null,
        },
        surroundings,
        "Checkout",
      )?.line,
    ).toBe("The move was cancelled.");
  });

  it("keeps names private if the sender's name is an address", () => {
    const names = new Map([
      ["user-dana", "dana@example.com"],
      ["env-acme", "Acme Platform"],
    ]);
    expect(
      taskMoveRequestLine(request, { ...surroundings, names }, null)?.line,
    ).toBe(
      "Acme Platform wants to move this task to you. You have until 9 January to accept.",
    );
  });

  it("uses concise terminal notices", () => {
    expect(
      taskMoveEndedLine(baseMove({ endReason: "cancelled" }), "Acme"),
    ).toBe("Move cancelled. Everything is back as it was.");
  });
});
