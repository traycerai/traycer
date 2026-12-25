import "../../__tests__/storage";
import type { TaskMovePlan } from "@traycer/protocol/host/epic/task-move-cloud";
import { describe, expect, it, vi } from "vitest";
import { planKey, planOf } from "../calls";

// Each reaches React Native, and reading a plan's key uses none of them.
vi.mock("../../../settings/machine/cell", () => ({}));
vi.mock("../../../settings/machine/fleet", () => ({}));
vi.mock("../../writes", () => ({}));

const personal: TaskMovePlan = {
  to: { kind: "personal" },
  targetHostId: "host",
  privateChatIds: [],
  leaveChatIds: [],
  cloudCopyChatIds: [],
};

describe("planOf", () => {
  it.each<[string, TaskMovePlan]>([
    ["the person's own tasks", personal],
    [
      "a team, with every choice made",
      {
        to: { kind: "team", environmentId: "team" },
        targetHostId: "host",
        privateChatIds: ["a"],
        leaveChatIds: ["b"],
        cloudCopyChatIds: ["c"],
      },
    ],
  ])("reads back the plan for a move to %s", (_, plan) => {
    expect(planOf(planKey(plan))).toEqual(plan);
  });

  it.each([
    ["text that is not JSON", "{"],
    [
      "a team with no id",
      JSON.stringify({ ...personal, to: { kind: "team" } }),
    ],
    ["no target computer", JSON.stringify({ ...personal, targetHostId: "" })],
  ])("refuses %s", (_, key) => {
    expect(() => planOf(key)).toThrow();
  });
});
