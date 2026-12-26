import { describe, expect, it } from "vitest";
import {
  boxOutOfFrame,
  caretOutOfFrame,
  intoFrame,
  outOfFrame,
  viewThrough,
  type FrameView,
} from "@traycer/protocol/host/browser/touch-frame-view";

/** A frame at 100,200 of the tile, 300 by 200 px of it, at half its size. */
const OUTER: FrameView = {
  x: 100,
  y: 200,
  scale: 0.5,
  zoom: 2,
  clip: { left: 100, top: 200, right: 400, bottom: 400 },
};
/** A frame in that one, at 40,60 of its px, 800 by 100 of them, doubled. */
const INNER: FrameView = {
  x: 40,
  y: 60,
  scale: 2,
  zoom: 1,
  clip: { left: 40, top: 60, right: 840, bottom: 160 },
};
/** The two together: the inner one reaches past the outer one's right side. */
const BOTH: FrameView = {
  x: 120,
  y: 230,
  scale: 1,
  zoom: 2,
  clip: { left: 120, top: 230, right: 400, bottom: 280 },
};

function through(views: readonly (FrameView | null)[]): FrameView {
  const view = viewThrough(views);
  if (view === null) throw new Error("a frame has no view");
  return view;
}

describe("frames within frames", () => {
  it("puts their scales together, takes the outermost zoom and clips to both", () => {
    expect(through([OUTER, INNER])).toEqual(BOTH);
  });

  it("takes a point of the inner frame out and back", () => {
    const view = through([OUTER, INNER]);
    const point = { x: 30, y: 10 };

    expect(outOfFrame(view, point)).toEqual({ x: 150, y: 240 });
    expect(intoFrame(view, outOfFrame(view, point))).toEqual(point);
  });

  it("has no view once one of them has none", () => {
    expect(viewThrough([OUTER, null])).toBeNull();
    expect(viewThrough([null, INNER])).toBeNull();
  });

  it("keeps the clip of the frames around one that names none", () => {
    expect(through([OUTER, { ...INNER, clip: null }]).clip).toEqual(OUTER.clip);
  });

  it("cuts a box at the clip", () => {
    expect(
      boxOutOfFrame(BOTH, { x: -10, y: 40, width: 30, height: 40 }),
    ).toEqual({ x: 120, y: 270, width: 20, height: 10 });
    expect(
      boxOutOfFrame(BOTH, { x: 400, y: 0, width: 30, height: 10 }),
    ).toMatchObject({ width: 0 });
  });

  it.each([
    { edge: "left", caret: { x: -50, y: 10 }, held: { x: 120, y: 240 } },
    { edge: "right", caret: { x: 500, y: 10 }, held: { x: 400, y: 240 } },
    // Scrolled out above or below, its foot or its head stands at the edge.
    { edge: "top", caret: { x: 30, y: -90 }, held: { x: 150, y: 214 } },
    { edge: "bottom", caret: { x: 30, y: 90 }, held: { x: 150, y: 280 } },
  ])(
    "holds an end that is scrolled out at the $edge edge",
    ({ caret, held }) => {
      expect(caretOutOfFrame(BOTH, { ...caret, width: 0, height: 16 })).toEqual(
        { ...held, width: 0, height: 16 },
      );
    },
  );
});
