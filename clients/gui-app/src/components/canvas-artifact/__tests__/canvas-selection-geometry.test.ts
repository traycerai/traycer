import { afterEach, describe, expect, it } from "vitest";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import {
  canvasSelectionCaptureRect,
  canvasSelectionShields,
  clipCanvasBox,
  transformCanvasBox,
} from "../canvas-selection-geometry";

const VIEWPORT_WIDTH = 100;
const VIEWPORT_HEIGHT = 80;

function area(boxes: readonly CanvasBox[]): number {
  return boxes.reduce((total, box) => total + box.width * box.height, 0);
}

function covers(boxes: readonly CanvasBox[], x: number, y: number): boolean {
  return boxes.some(
    (box) =>
      x >= box.x &&
      x < box.x + box.width &&
      y >= box.y &&
      y < box.y + box.height,
  );
}

/** jsdom lays nothing out, so each box is told where on screen it is. */
function boxAt<Tag extends "div" | "dialog" | "iframe">(
  parent: Element,
  tag: Tag,
  rect: CanvasBox,
): HTMLElementTagNameMap[Tag] {
  const element = document.createElement(tag);
  element.getBoundingClientRect = () =>
    new DOMRect(rect.x, rect.y, rect.width, rect.height);
  parent.append(element);
  return element;
}

/** A box that cuts what it holds to itself, such as a pane or a scroller. */
function clippingBoxAt(parent: Element, rect: CanvasBox): HTMLElement {
  const element = boxAt(parent, "div", rect);
  element.style.overflowX = "hidden";
  element.style.overflowY = "hidden";
  return element;
}

/** A board's frame drawn at full size: a page pixel is a screen pixel. */
function frameAt(parent: Element, rect: CanvasBox): HTMLIFrameElement {
  const frame = boxAt(parent, "iframe", rect);
  Object.defineProperty(frame, "clientWidth", { value: rect.width });
  Object.defineProperty(frame, "clientHeight", { value: rect.height });
  return frame;
}

/**
 * A clipping board, `own` pixels in size and drawn in `drawn`, with its frame.
 * The caller rounds its corners.
 */
function boardAt(
  parent: Element,
  drawn: CanvasBox,
  own: { readonly width: number; readonly height: number },
): { readonly board: HTMLElement; readonly frame: HTMLIFrameElement } {
  const board = clippingBoxAt(parent, drawn);
  Object.defineProperty(board, "offsetWidth", { value: own.width });
  const frame = boxAt(board, "iframe", drawn);
  Object.defineProperty(frame, "clientWidth", { value: own.width });
  Object.defineProperty(frame, "clientHeight", { value: own.height });
  return { board, frame };
}

/** To a hundredth of a pixel: what a round corner takes off is irrational. */
function toHundredths(rect: CanvasBox | null): CanvasBox | null {
  if (rect === null) return null;
  const round = (value: number): number => Math.round(value * 100) / 100;
  return {
    x: round(rect.x),
    y: round(rect.y),
    width: round(rect.width),
    height: round(rect.height),
  };
}

// jsdom's window, which also cuts every rectangle, is 1024 by 768.
describe("canvasSelectionCaptureRect", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("stops at the edge of a box that clips the frame", () => {
    const pane = clippingBoxAt(document.body, {
      x: 100,
      y: 50,
      width: 400,
      height: 300,
    });
    const frame = frameAt(pane, { x: 0, y: 0, width: 800, height: 600 });

    expect(
      canvasSelectionCaptureRect(frame, {
        x: 60,
        y: 30,
        width: 80,
        height: 60,
      }),
    ).toEqual({ x: 100, y: 50, width: 60, height: 60 });
  });

  it("stops at the edge of the scroller, for a canvas in a chat card scrolled half away", () => {
    const pane = clippingBoxAt(document.body, {
      x: 0,
      y: 0,
      width: 600,
      height: 600,
    });
    const messages = clippingBoxAt(pane, {
      x: 0,
      y: 200,
      width: 600,
      height: 400,
    });
    // The top half of the card's canvas is above the list that scrolls.
    const frame = frameAt(messages, { x: 0, y: 0, width: 600, height: 400 });

    expect(
      canvasSelectionCaptureRect(frame, {
        x: 50,
        y: 150,
        width: 100,
        height: 100,
      }),
    ).toEqual({ x: 30, y: 200, width: 140, height: 70 });
  });

  it("is not stopped by a clipping box that an absolutely placed frame escapes", () => {
    const pane = clippingBoxAt(document.body, {
      x: 0,
      y: 0,
      width: 600,
      height: 400,
    });
    pane.style.position = "relative";
    const narrow = clippingBoxAt(pane, {
      x: 0,
      y: 0,
      width: 100,
      height: 400,
    });
    const frame = frameAt(narrow, { x: 0, y: 0, width: 800, height: 600 });
    frame.style.position = "absolute";

    // Far past the narrow box, and across the pane's own edge.
    expect(
      canvasSelectionCaptureRect(frame, {
        x: 550,
        y: 50,
        width: 100,
        height: 50,
      }),
    ).toEqual({ x: 530, y: 30, width: 70, height: 90 });
  });

  it("follows a raised canvas, a dialog, beyond the pane it sits in", () => {
    const pane = clippingBoxAt(document.body, {
      x: 100,
      y: 100,
      width: 200,
      height: 200,
    });
    // Positioned, as a tile's pane is, so it would cut a dialog in the flow.
    pane.style.position = "relative";
    const dialog = boxAt(pane, "dialog", {
      x: 50,
      y: 50,
      width: 300,
      height: 300,
    });
    dialog.setAttribute("open", "");
    dialog.setAttribute("aria-modal", "true");
    dialog.style.overflowX = "hidden";
    dialog.style.overflowY = "hidden";
    const frame = frameAt(dialog, { x: 0, y: 0, width: 800, height: 600 });

    // Past the pane on both sides, and cut by the dialog alone.
    expect(
      canvasSelectionCaptureRect(frame, {
        x: 20,
        y: 20,
        width: 400,
        height: 100,
      }),
    ).toEqual({ x: 50, y: 50, width: 300, height: 90 });
  });

  it("ends the picture inside a raised panel's round corner", () => {
    const pane = clippingBoxAt(document.body, {
      x: 0,
      y: 0,
      width: 500,
      height: 700,
    });
    pane.style.position = "relative";
    const dialog = boxAt(pane, "dialog", {
      x: 0,
      y: 0,
      width: 1000,
      height: 700,
    });
    dialog.setAttribute("open", "");
    dialog.setAttribute("aria-modal", "true");
    // The next pane shows behind the panel's 10px corners.
    const panelRect = { x: 16, y: 16, width: 968, height: 668 };
    const panel = clippingBoxAt(dialog, panelRect);
    panel.style.borderTopLeftRadius = "10px";
    panel.style.borderTopRightRadius = "10px";
    panel.style.borderBottomRightRadius = "10px";
    panel.style.borderBottomLeftRadius = "10px";
    const frame = frameAt(panel, panelRect);

    // The element ends 8px short of the corner, and its margin reaches past it.
    const rect = canvasSelectionCaptureRect(frame, {
      x: 900,
      y: 600,
      width: 60,
      height: 60,
    });
    expect(toHundredths(rect)).toEqual({
      x: 896,
      y: 596,
      width: 84.07,
      height: 84.07,
    });
  });

  it.each([
    // The picture's own corner is the 4px one: the largest still counts.
    ["one corner rounder than the rest", ["12px", "4px", "4px", "4px"], 131.97],
    // A pill says far more than half the box, and is drawn as half.
    ["a pill's", ["9999px", "9999px", "9999px", "9999px"], 95.07],
  ])(
    "ends the picture inside the corners of a board drawn at twice its size: %s",
    (_name, [topLeft, topRight, bottomRight, bottomLeft], side) => {
      const pane = clippingBoxAt(document.body, {
        x: 0,
        y: 0,
        width: 800,
        height: 600,
      });
      // Over another board, which shows behind its corners.
      const { board, frame } = boardAt(
        pane,
        { x: 0, y: 0, width: 400, height: 300 },
        { width: 200, height: 150 },
      );
      board.style.borderTopLeftRadius = topLeft;
      board.style.borderTopRightRadius = topRight;
      board.style.borderBottomRightRadius = bottomRight;
      board.style.borderBottomLeftRadius = bottomLeft;

      const rect = canvasSelectionCaptureRect(frame, {
        x: 150,
        y: 100,
        width: 40,
        height: 40,
      });
      expect(toHundredths(rect)).toEqual({
        x: 260,
        y: 160,
        width: side,
        height: side,
      });
    },
  );

  it("gives nothing for a rounded board too small to hold a pixel inside its corners", () => {
    const pane = clippingBoxAt(document.body, {
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    });
    // Zoomed far out: 960 of its own pixels in 1.5 on the screen.
    const { board, frame } = boardAt(
      pane,
      { x: 100, y: 100, width: 1.5, height: 1.5 },
      { width: 960, height: 960 },
    );
    board.style.borderTopLeftRadius = "12px";

    expect(
      canvasSelectionCaptureRect(frame, {
        x: 0,
        y: 0,
        width: 960,
        height: 960,
      }),
    ).toBeNull();
  });

  it("gives nothing when only the page around the element is in view", () => {
    const pane = clippingBoxAt(document.body, {
      x: 100,
      y: 0,
      width: 400,
      height: 400,
    });
    const frame = frameAt(pane, { x: 0, y: 0, width: 800, height: 600 });

    // The element ends 10px short of the pane, and its 20px margin reaches in.
    expect(
      canvasSelectionCaptureRect(frame, {
        x: 50,
        y: 50,
        width: 40,
        height: 40,
      }),
    ).toBeNull();
  });

  // Counted as a whole pixel wide or tall, it would reach into the pane.
  it.each([
    ["left", { x: 99.5, y: 150, width: 0.25, height: 40 }],
    ["top", { x: 150, y: 99.5, width: 40, height: 0.25 }],
  ])(
    "gives nothing for an element thinner than a pixel, wholly past the pane's %s edge",
    (_edge, box) => {
      const pane = clippingBoxAt(document.body, {
        x: 100,
        y: 100,
        width: 400,
        height: 400,
      });
      const frame = frameAt(pane, { x: 0, y: 0, width: 800, height: 600 });

      expect(canvasSelectionCaptureRect(frame, box)).toBeNull();
    },
  );

  it("still frames an element that has no size of its own", () => {
    const frame = frameAt(document.body, {
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    });

    expect(
      canvasSelectionCaptureRect(frame, {
        x: 100,
        y: 100,
        width: 0,
        height: 0,
      }),
    ).toEqual({ x: 80, y: 80, width: 40, height: 40 });
  });
});

describe("transformCanvasBox", () => {
  it("scales then translates", () => {
    expect(
      transformCanvasBox(
        { x: 10, y: 20, width: 30, height: 40 },
        { x: 5, y: -5, scaleX: 2, scaleY: 0.5 },
      ),
    ).toEqual({ x: 25, y: 5, width: 60, height: 20 });
  });
});

describe("clipCanvasBox", () => {
  const viewport = { x: 0, y: 0, width: 100, height: 100 };

  it("keeps a box that is fully inside", () => {
    const box = { x: 10, y: 10, width: 20, height: 20 };
    expect(clipCanvasBox(box, viewport)).toEqual(box);
  });

  it("trims a partially overlapping box", () => {
    expect(
      clipCanvasBox({ x: 90, y: -10, width: 30, height: 30 }, viewport),
    ).toEqual({ x: 90, y: 0, width: 10, height: 20 });
  });

  it("returns null when fully outside", () => {
    expect(
      clipCanvasBox({ x: 200, y: 200, width: 10, height: 10 }, viewport),
    ).toBeNull();
  });

  it("returns null when only touching an edge", () => {
    expect(
      clipCanvasBox({ x: 100, y: 0, width: 10, height: 10 }, viewport),
    ).toBeNull();
  });
});

describe("canvasSelectionShields", () => {
  it("covers the whole viewport with one shield when nothing is selected", () => {
    expect(
      canvasSelectionShields(null, VIEWPORT_WIDTH, VIEWPORT_HEIGHT),
    ).toEqual([{ x: 0, y: 0, width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT }]);
  });

  it("leaves exactly the selected box open when it sits in the middle", () => {
    const box = { x: 20, y: 10, width: 30, height: 40 };
    const shields = canvasSelectionShields(
      box,
      VIEWPORT_WIDTH,
      VIEWPORT_HEIGHT,
    );
    expect(shields).toHaveLength(4);
    expect(area(shields)).toBe(VIEWPORT_WIDTH * VIEWPORT_HEIGHT - area([box]));
    expect(covers(shields, 35, 30)).toBe(false);
    expect(covers(shields, 19, 30)).toBe(true);
    expect(covers(shields, 50, 30)).toBe(true);
    expect(covers(shields, 35, 9)).toBe(true);
    expect(covers(shields, 35, 50)).toBe(true);
  });

  it("drops zero-size shields for a box in a corner", () => {
    const shields = canvasSelectionShields(
      { x: 0, y: 0, width: 30, height: 40 },
      VIEWPORT_WIDTH,
      VIEWPORT_HEIGHT,
    );
    expect(shields).toHaveLength(2);
    expect(area(shields)).toBe(VIEWPORT_WIDTH * VIEWPORT_HEIGHT - 30 * 40);
  });

  it("clips a box that extends past the viewport", () => {
    const shields = canvasSelectionShields(
      { x: 80, y: 60, width: 50, height: 50 },
      VIEWPORT_WIDTH,
      VIEWPORT_HEIGHT,
    );
    expect(area(shields)).toBe(VIEWPORT_WIDTH * VIEWPORT_HEIGHT - 20 * 20);
    expect(covers(shields, 90, 70)).toBe(false);
  });

  it("shields everything when the box is fully outside", () => {
    expect(
      canvasSelectionShields(
        { x: 500, y: 500, width: 10, height: 10 },
        VIEWPORT_WIDTH,
        VIEWPORT_HEIGHT,
      ),
    ).toEqual([{ x: 0, y: 0, width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT }]);
  });
});
