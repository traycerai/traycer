import { describe, expect, it } from "vitest";
import { unservedCauseAfterIncompatible } from "../pool-task-unserved";

describe("the cause a pool task ends with when its connection is incompatible", () => {
  it("keeps a verdict that no instance can hold the task", () => {
    expect(unservedCauseAfterIncompatible("too-large")).toBe("too-large");
  });

  it.each([null, "lanes", "task"] as const)(
    "is the lanes cause when the task had %s",
    (current) => {
      expect(unservedCauseAfterIncompatible(current)).toBe("lanes");
    },
  );
});
