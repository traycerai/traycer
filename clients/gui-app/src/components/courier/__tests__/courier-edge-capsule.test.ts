import { clearFootPositions } from "@/components/courier/courier-edge-capsule";
import { describe, expect, it } from "vitest";

describe("room along a bubble's foot when both corners are blocked", () => {
  it("fits the actions between the column's edge and the thread chip", () => {
    const column = new DOMRect(16, 0, 358, 200);
    const chip = new DOMRect(126, 180, 222, 72);
    expect(clearFootPositions(column, 110, 204, [chip])).toEqual([16]);
    expect(clearFootPositions(column, 136, 204, [chip])).toEqual([]);
  });

  it("tries the nearest clear gap around the arrow without covering a turn mark", () => {
    const column = new DOMRect(16, 0, 324, 640);
    const arrow = new DOMRect(152, 596, 32, 32);
    const marks = new DOMRect(314, 600, 30, 160);
    expect(clearFootPositions(column, 136, 120, [arrow, marks])).toEqual([16]);
    expect(clearFootPositions(column, 110, 120, [arrow, marks])).toEqual([
      184, 42, 204, 16,
    ]);
  });
});
