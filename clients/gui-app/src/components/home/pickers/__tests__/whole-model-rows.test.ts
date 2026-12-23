import { describe, expect, it } from "vitest";
import { wholeRowsAround } from "@/components/home/pickers/whole-model-rows";

/** A provider's heading stands over its first model, in the same row. */
const ROW = 36;
const HEADED = 64;

describe("wholeRowsAround", () => {
  it("counts a heading in the row it stands over", () => {
    const heights = [HEADED, ROW, ROW, ROW, ROW, ROW, ROW, ROW];
    // 252px is seven plain rows, but here a heading and six rows.
    expect(wholeRowsAround(heights, 0, 252)).toEqual({
      first: 0,
      height: HEADED + 5 * ROW,
    });
  });

  it("opens around a chosen model in a later group, whole at both ends", () => {
    const heights = [HEADED, ROW, ROW, ROW, HEADED, ROW, ROW, ROW, ROW];
    const view = wholeRowsAround(heights, 5, 200);
    expect(view).toEqual({ first: 3, height: HEADED + 3 * ROW });
  });

  it("fills upward from the last row, so the end of the list is whole too", () => {
    const heights = Array.from({ length: 10 }, () => ROW);
    expect(wholeRowsAround(heights, 9, 130)).toEqual({
      first: 7,
      height: 3 * ROW,
    });
  });

  it("caps nothing when all rows fit, or when not even one does", () => {
    expect(wholeRowsAround([ROW, ROW], 0, 200)).toBeNull();
    expect(wholeRowsAround([ROW, ROW, ROW], 0, 20)).toBeNull();
  });
});
