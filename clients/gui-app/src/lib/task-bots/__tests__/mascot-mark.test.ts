import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BotMascotFrame } from "@/components/task-bots/bot-mascot-frame";
import {
  chatMascot,
  drawMascotMark,
  MASCOT_AT_REST,
  type MascotLook,
} from "../mascot-mark";

describe("mascot drawing reuse", () => {
  it("does not redraw when a mascot frame renders the same look again", () => {
    let eyeReads = 0;
    const base = chatMascot("drawing-reuse", null);
    const look: MascotLook = {
      ...base,
      shape: "blob",
      eyewear: "none",
      accessory: "none",
      ramp: {
        ...base.ramp,
        get eye() {
          eyeReads += 1;
          return "#f102d3";
        },
      },
    };
    const render = () =>
      renderToStaticMarkup(
        createElement(BotMascotFrame, {
          mascot: look,
          pose: MASCOT_AT_REST,
          size: "sm",
          sprite: null,
          testId: "drawing-reuse",
        }),
      );
    const firstMarkup = render();
    const firstReads = eyeReads;
    const secondMarkup = render();

    expect(firstReads).toBeGreaterThan(1);
    expect(eyeReads - firstReads).toBe(1);
    expect(secondMarkup).toBe(firstMarkup);
  });

  it("keeps different looks, sizes, and poses separate", () => {
    const firstLook = chatMascot("drawing-variants", null);
    const first = drawMascotMark(firstLook, 24, MASCOT_AT_REST);
    expect(drawMascotMark(firstLook, 32, MASCOT_AT_REST)).not.toBe(first);
    expect(
      drawMascotMark(firstLook, 24, { expression: "away", beat: 0 }),
    ).not.toBe(first);
    expect(
      drawMascotMark(firstLook, 24, { expression: "working", beat: 1 }),
    ).not.toEqual(
      drawMascotMark(firstLook, 24, { expression: "working", beat: 3 }),
    );
    const look: MascotLook = {
      ...chatMascot("drawing-eviction", null),
      shape: "blob",
      eyewear: "none",
      accessory: "none",
    };
    const plain = drawMascotMark(look, 24, MASCOT_AT_REST);
    const otherColor: MascotLook = {
      ...look,
      ramp: { ...look.ramp, eye: "#010203" },
    };
    expect(drawMascotMark(otherColor, 24, MASCOT_AT_REST)).not.toEqual(plain);
    expect(
      drawMascotMark({ ...look, shape: "cat" }, 24, MASCOT_AT_REST),
    ).not.toEqual(plain);
    expect(
      drawMascotMark({ ...look, eyewear: "glasses" }, 24, MASCOT_AT_REST),
    ).not.toEqual(plain);
    expect(
      drawMascotMark({ ...look, accessory: "antenna" }, 24, MASCOT_AT_REST),
    ).not.toEqual(plain);
  });

  it("keeps a recently used drawing and evicts the next oldest at 256", () => {
    const base = chatMascot("drawing-lru", null);
    const drawingAt = (index: number) => {
      const eye = `#${(index + 0x100000).toString(16)}`;
      return drawMascotMark(
        { ...base, ramp: { ...base.ramp, eye } },
        24,
        MASCOT_AT_REST,
      );
    };
    const first = drawingAt(0);
    const second = drawingAt(1);
    for (let index = 2; index < 256; index += 1) drawingAt(index);
    expect(drawingAt(0)).toBe(first);
    drawingAt(256);
    expect(drawingAt(0)).toBe(first);
    const evicted = drawingAt(1);
    expect(evicted).not.toBe(second);
    expect(evicted).toEqual(second);
  });
});
