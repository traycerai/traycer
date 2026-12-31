import type { FrameView } from "@traycer/protocol/host/browser/touch-frame-view";

/**
 * Cases for how a page script says an embed is shown, from the boxes of the
 * frames around it. The scripts the desktop app and the host inject share them.
 */

type Sides = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};

/** A frame element as its own document lays it out. */
export type FrameBoxCase = {
  /** `getBoundingClientRect()` in that document's px. */
  readonly rect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  readonly offsetWidth: number;
  readonly offsetHeight: number;
  readonly clientLeft: number;
  readonly clientTop: number;
  readonly clientWidth: number;
  readonly clientHeight: number;
  readonly padding: Sides;
};

export type FrameViewCase = {
  readonly name: string;
  /** The embed's frame first, then each frame around the one before. */
  readonly frames: readonly FrameBoxCase[];
  /** The outermost document's visual viewport. */
  readonly viewport: {
    readonly scale: number;
    readonly offsetLeft: number;
    readonly offsetTop: number;
  };
  readonly expected: FrameView | null;
};

const UNZOOMED = { scale: 1, offsetLeft: 0, offsetTop: 0 };

const NO_PADDING: Sides = { left: 0, top: 0, right: 0, bottom: 0 };

/** A frame with no border or padding, shown `by` times the size it is laid out. */
function plainFrame(
  left: number,
  top: number,
  width: number,
  height: number,
  by: number,
): FrameBoxCase {
  return {
    rect: { left, top, width: width * by, height: height * by },
    offsetWidth: width,
    offsetHeight: height,
    clientLeft: 0,
    clientTop: 0,
    clientWidth: width,
    clientHeight: height,
    padding: NO_PADDING,
  };
}

/** At 20,100 with a border of 2 px and uneven padding around 300 by 208. */
const BORDERED: FrameBoxCase = {
  rect: { left: 20, top: 100, width: 324, height: 224 },
  offsetWidth: 324,
  offsetHeight: 224,
  clientLeft: 2,
  clientTop: 2,
  clientWidth: 320,
  clientHeight: 220,
  padding: { left: 10, top: 6, right: 10, bottom: 6 },
};

export const FRAME_VIEW_CASES: readonly FrameViewCase[] = [
  {
    name: "a frame with a border and padding",
    frames: [BORDERED],
    viewport: UNZOOMED,
    expected: {
      x: 32,
      y: 108,
      scale: 1,
      zoom: 1,
      clip: { left: 32, top: 108, right: 332, bottom: 316 },
    },
  },
  {
    name: "that frame on a page zoomed to 2.5 and moved",
    frames: [BORDERED],
    viewport: { scale: 2.5, offsetLeft: 8, offsetTop: 40 },
    expected: {
      x: 60,
      y: 170,
      scale: 2.5,
      zoom: 2.5,
      clip: { left: 60, top: 170, right: 810, bottom: 690 },
    },
  },
  {
    name: "a frame that reaches out of the half-size one around it",
    frames: [
      plainFrame(50, 30, 200, 300, 1),
      plainFrame(20, 100, 300, 200, 0.5),
    ],
    viewport: UNZOOMED,
    expected: {
      x: 45,
      y: 115,
      scale: 0.5,
      zoom: 1,
      clip: { left: 45, top: 115, right: 145, bottom: 200 },
    },
  },
  {
    name: "a squeezed frame",
    frames: [
      {
        ...plainFrame(20, 100, 300, 200, 1),
        rect: { left: 20, top: 100, width: 200, height: 100 },
      },
    ],
    viewport: UNZOOMED,
    expected: null,
  },
  {
    name: "a frame in a turned one",
    frames: [
      plainFrame(50, 30, 200, 300, 1),
      {
        ...plainFrame(20, 100, 300, 200, 1),
        rect: { left: 20, top: 100, width: 200, height: 300 },
      },
    ],
    viewport: UNZOOMED,
    expected: null,
  },
  {
    name: "a frame that is not drawn",
    frames: [plainFrame(0, 0, 0, 0, 1)],
    viewport: UNZOOMED,
    expected: null,
  },
];
