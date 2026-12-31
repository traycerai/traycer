import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { releaseUnusedHeap } from "../release-heap";

const MB = 1024 * 1024;

/** Fills about 60 MB of the heap with small objects and drops them all. */
function makeGarbage(): void {
  const kept: Array<{ readonly at: number; readonly text: string }> = [];
  while (kept.length < 800_000) {
    kept.push({ at: kept.length, text: `entry ${kept.length}` });
  }
}

describe("releaseUnusedHeap", () => {
  it("gives the pages garbage filled back at once", () => {
    makeGarbage();
    const before = process.memoryUsage().heapTotal;

    releaseUnusedHeap();

    expect(before - process.memoryUsage().heapTotal).toBeGreaterThan(30 * MB);
  });

  it("leaves `gc` out of every context made later", () => {
    releaseUnusedHeap();

    expect(runInNewContext("typeof gc")).toBe("undefined");
  });
});
