import { describe, expect, it } from "vitest";
import { rowDropSide, stripDropLine } from "../strip-drop-line";

describe("stripDropLine", () => {
  it("sits before the row the drop lands in front of", () => {
    expect(stripDropLine(4, 2, null)).toEqual({ index: 2, side: "before" });
  });

  it("sits after the last row when the drop is past the end", () => {
    expect(stripDropLine(4, 4, null)).toEqual({ index: 3, side: "after" });
  });

  it("places the line against the rows around the dragged row, not against the dragged row", () => {
    // Dropping at either edge of the dragged row (index 2) is a no-op move,
    // drawn against the row beyond it rather than on the row that left.
    expect(stripDropLine(4, 2, 2)).toEqual({ index: 3, side: "before" });
    expect(stripDropLine(4, 3, 2)).toEqual({ index: 3, side: "before" });
  });

  it("falls back to the row before the dragged row when it is the last", () => {
    expect(stripDropLine(3, 2, 2)).toEqual({ index: 1, side: "after" });
    expect(stripDropLine(3, 3, 2)).toEqual({ index: 1, side: "after" });
  });

  it("draws nothing without a drop or a row to carry it", () => {
    expect(stripDropLine(1, null, 0)).toBeNull();
    expect(stripDropLine(1, 1, 0)).toBeNull();
    expect(stripDropLine(0, 0, null)).toBeNull();
  });

  it("is read by the row it is on", () => {
    const line = stripDropLine(4, 2, null);
    expect(rowDropSide(line, 2)).toBe("before");
    expect(rowDropSide(line, 1)).toBeNull();
    expect(rowDropSide(null, 2)).toBeNull();
  });
});
