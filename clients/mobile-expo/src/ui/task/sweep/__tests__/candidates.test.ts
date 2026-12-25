import { describe, expect, it } from "vitest";
import { rowOf } from "../candidates";
import { entry, holder, TASKS } from "./fixtures";

describe("rowOf", () => {
  it("ticks a landed worktree that only these tasks use", () => {
    expect(rowOf(entry("/w", {}), TASKS, [])).toMatchObject({
      defaultChecked: true,
      disabled: false,
      note: null,
    });
  });

  it.each<[string, Parameters<typeof entry>[1], string, boolean]>([
    ["not yet checked", { resolvedAt: null }, "checking", true],
    [
      "used by another task",
      {
        owners: [
          { epicId: "task", ownerKind: "chat", ownerId: "a", updatedAt: 1 },
          { epicId: "other", ownerKind: "chat", ownerId: "b", updatedAt: 1 },
        ],
      },
      "shared",
      false,
    ],
    ["not landed", { uncommittedCount: 1 }, "not-landed", false],
    ["in use", { inUse: true }, "in-use", false],
  ])("leaves a worktree %s unticked", (_, overrides, note, disabled) => {
    expect(rowOf(entry("/w", overrides), TASKS, [])).toMatchObject({
      defaultChecked: false,
      note,
      disabled,
    });
  });

  it("says who is working only when that was read", () => {
    const inUse = entry("/w", { inUse: true });
    expect(rowOf(inUse, TASKS, [holder])).toMatchObject({
      holders: [holder],
      holdersStatus: "ready",
    });
    expect(rowOf(inUse, TASKS, []).holdersStatus).toBe("unknown");
  });
});
