import { describe, expect, it } from "vitest";
import {
  chatMascot,
  drawMascotMark,
  MASCOT_AT_REST,
  type MascotLook,
} from "../mascot-mark";

describe("mascot drawing reuse", () => {
  it("reuses a drawing for the same look, size, and pose", () => {
    const firstLook = chatMascot("drawing-reuse", null);
    const secondLook = chatMascot("drawing-reuse", null);
    const first = drawMascotMark(firstLook, 24, MASCOT_AT_REST);

    expect(drawMascotMark(secondLook, 24, MASCOT_AT_REST)).toBe(first);
    expect(drawMascotMark(secondLook, 32, MASCOT_AT_REST)).not.toBe(first);
    expect(
      drawMascotMark(secondLook, 24, { expression: "away", beat: 0 }),
    ).not.toBe(first);
    expect(
      drawMascotMark(secondLook, 24, { expression: "working", beat: 1 }),
    ).not.toEqual(
      drawMascotMark(secondLook, 24, { expression: "working", beat: 3 }),
    );
  });

  it("keeps different colors separate and bounds retained drawings", () => {
    const look: MascotLook = {
      ...chatMascot("drawing-eviction", null),
      shape: "blob",
      eyewear: "none",
      accessory: "none",
    };
    const first = drawMascotMark(look, 24, MASCOT_AT_REST);
    const otherColor: MascotLook = {
      ...look,
      ramp: { ...look.ramp, eye: "#010203" },
    };
    expect(drawMascotMark(otherColor, 24, MASCOT_AT_REST)).not.toEqual(first);
    expect(
      drawMascotMark({ ...look, shape: "cat" }, 24, MASCOT_AT_REST),
    ).not.toEqual(first);
    expect(
      drawMascotMark({ ...look, eyewear: "glasses" }, 24, MASCOT_AT_REST),
    ).not.toEqual(first);
    expect(
      drawMascotMark({ ...look, accessory: "antenna" }, 24, MASCOT_AT_REST),
    ).not.toEqual(first);

    for (let index = 0; index < 256; index += 1) {
      const eye = `#${(index + 0x100000).toString(16)}`;
      drawMascotMark(
        { ...look, ramp: { ...look.ramp, eye } },
        24,
        MASCOT_AT_REST,
      );
    }
    const afterEviction = drawMascotMark(look, 24, MASCOT_AT_REST);
    expect(afterEviction).not.toBe(first);
    expect(afterEviction).toEqual(first);
  });
});
