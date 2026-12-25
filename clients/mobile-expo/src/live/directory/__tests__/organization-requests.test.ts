import { describe, expect, it } from "vitest";
import { nextRequests } from "../organization/requests";

describe("nextRequests", () => {
  it("shares tasks out by the limit", () => {
    expect(nextRequests([], new Set(["a", "b", "c"]), 2)).toEqual([
      ["a", "b"],
      ["c"],
    ]);
  });

  it("leaves a request whose tasks are all still wanted", () => {
    const full = ["a", "b"];
    const part = ["c"];
    const next = nextRequests([full, part], new Set(["a", "b", "c"]), 2);
    expect(next[0]).toBe(full);
    expect(next[1]).toBe(part);
  });

  it("adds a new task to the last request with room", () => {
    const full = ["a", "b"];
    const next = nextRequests([full, ["c"]], new Set(["a", "b", "c", "d"]), 2);
    expect(next[0]).toBe(full);
    expect(next[1]).toEqual(["c", "d"]);
  });

  it("drops a gone task and an emptied request", () => {
    const kept = ["c", "d"];
    const next = nextRequests([["a", "b"], kept], new Set(["c", "d"]), 2);
    expect(next).toEqual([["c", "d"]]);
    expect(next[0]).toBe(kept);
  });
});
