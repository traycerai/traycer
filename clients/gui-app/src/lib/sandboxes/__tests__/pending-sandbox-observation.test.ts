import { describe, expect, it } from "vitest";
import {
  wakeReadBoundary,
  type UnconfirmedWake,
} from "@/lib/sandboxes/pending-sandbox-observation";

function lostWake(requestedAt: number): UnconfirmedWake {
  return {
    kind: "unconfirmed",
    name: "build-box",
    previousAt: 100,
    source: "suspended",
    evidence: { verb: "resume", result: "unproved", cause: null },
    requestedAt,
  };
}

describe("wakeReadBoundary", () => {
  it("keeps separate boundaries for two sends' wakes asked in the same millisecond", () => {
    const first = lostWake(1_000);
    const second = lostWake(1_000);
    expect(wakeReadBoundary(first, 4)).toBe(4);
    expect(wakeReadBoundary(second, 5)).toBe(5);
    expect(wakeReadBoundary(first, 6)).toBe(4);
  });

  it("starts from this renderer's own reads for a wake read back from storage", () => {
    const saved = lostWake(1_000);
    expect(wakeReadBoundary(saved, 4)).toBe(4);
    const restored: UnconfirmedWake = structuredClone(saved);
    expect(wakeReadBoundary(restored, 7)).toBe(7);
  });
});
