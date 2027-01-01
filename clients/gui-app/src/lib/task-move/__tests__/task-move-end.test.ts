import { describe, expect, it } from "vitest";
import { baseMove, INPUTS } from "@/lib/task-move/__tests__/task-move-fixtures";
import { buildMoveOverview, INITIAL_MOVE_CHOICES } from "../task-move-facts";
import {
  destinationComputer,
  endComputer,
  moveResultLine,
  movedTrees,
  waitingForTarget,
} from "../task-move-end";

const facts = buildMoveOverview(INPUTS, INITIAL_MOVE_CHOICES);

describe("task move endings", () => {
  it.each([
    ["moved", "done", "Moved to Acme"],
    ["cancelled", "cancelled", null],
    ["declined", "cancelled", null],
    ["expired", "cancelled", null],
    ["auto-cancelled", "cancelled", "The move didn’t finish"],
    ["unknown", "cancelled", null],
  ] as const)(
    "shows the expected end line for %s",
    (endReason, state, line) => {
      expect(moveResultLine(baseMove({ state, endReason }), "Acme")).toBe(line);
    },
  );

  it("uses the server target and its live presence for late arrival", () => {
    const move = baseMove({
      state: "done",
      endReason: "moved",
      targetHostId: "host-box",
      chats: [
        { chatId: "c-api", state: "rekeyed", sourceHostId: "host-laptop" },
      ],
    });
    expect(endComputer(move, facts)?.hostId).toBe("host-box");
    expect(destinationComputer(move, facts, "Build node")).toBe("Build node");
    expect(
      waitingForTarget(move, facts, {
        offlineHostIds: new Set(["host-box"]),
        onlineHostIds: new Set(),
      }),
    ).toBe(true);
    expect(
      waitingForTarget(move, facts, {
        offlineHostIds: new Set(),
        onlineHostIds: new Set(["host-box"]),
      }),
    ).toBe(false);
  });

  it("counts moved bot trees from server chat states", () => {
    const move = baseMove({
      state: "done",
      endReason: "moved",
      chats: [
        { chatId: "c-api", state: "rekeyed", sourceHostId: "host-laptop" },
        { chatId: "c-notes", state: "copied", sourceHostId: "host-laptop" },
      ],
    });
    expect(movedTrees(move, facts).map((tree) => tree.root.chatId)).toEqual([
      "c-api",
      "c-notes",
    ]);
  });
});
