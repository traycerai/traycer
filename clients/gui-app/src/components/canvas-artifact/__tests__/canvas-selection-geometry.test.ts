import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import {
  canvasSelectionCaptureRect,
  canvasSelectionShields,
  canvasSelectionShowsWell,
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
 * A clipping box, `own` pixels in size and drawn in `drawn`, with a frame that
 * fills it. The caller rounds its corners.
 */
function framedBoxAt(
  parent: Element,
  drawn: CanvasBox,
  own: { readonly width: number; readonly height: number },
): { readonly box: HTMLElement; readonly frame: HTMLIFrameElement } {
  const box = clippingBoxAt(parent, drawn);
  Object.defineProperty(box, "offsetWidth", { value: own.width });
  const frame = boxAt(box, "iframe", drawn);
  Object.defineProperty(frame, "clientWidth", { value: own.width });
  Object.defineProperty(frame, "clientHeight", { value: own.height });
  return { box, frame };
}

/** A board as its canvas holds it: a framed box in a node stacked at `z`. */
function boardOnCanvasAt(
  canvas: Element,
  drawn: CanvasBox,
  z: number,
): { readonly box: HTMLElement; readonly frame: HTMLIFrameElement } {
  return framedBoxAt(nodeAt(canvas, drawn, "board", z), drawn, drawn);
}

/** One item of a canvas, stacked at `z`. */
function nodeAt(
  canvas: Element,
  rect: CanvasBox,
  type: "board" | "sticky",
  z: number,
): HTMLElement {
  const node = boxAt(canvas, "div", rect);
  node.className = `react-flow__node react-flow__node-${type}`;
  node.style.zIndex = String(z);
  return node;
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
    "ends the picture inside the corners of a box drawn at twice its size: %s",
    (_name, [topLeft, topRight, bottomRight, bottomLeft], side) => {
      const pane = clippingBoxAt(document.body, {
        x: 0,
        y: 0,
        width: 800,
        height: 600,
      });
      // Around a page that is no board: what lies behind shows at its corners.
      const { box, frame } = framedBoxAt(
        pane,
        { x: 0, y: 0, width: 400, height: 300 },
        { width: 200, height: 150 },
      );
      box.style.borderTopLeftRadius = topLeft;
      box.style.borderTopRightRadius = topRight;
      box.style.borderBottomRightRadius = bottomRight;
      box.style.borderBottomLeftRadius = bottomLeft;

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

  it("gives nothing for a rounded box too small to hold a pixel inside its corners", () => {
    const pane = clippingBoxAt(document.body, {
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    });
    // Zoomed far out: 960 of its own pixels in 1.5 on the screen.
    const { box, frame } = framedBoxAt(
      pane,
      { x: 100, y: 100, width: 1.5, height: 1.5 },
      { width: 960, height: 960 },
    );
    box.style.borderTopLeftRadius = "12px";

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

describe("canvasSelectionShowsWell", () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  const PANE = { x: 100, y: 100, width: 600, height: 400 };

  it.each([
    { zoom: 1, pixelsToOne: 1, well: true },
    { zoom: 0.99, pixelsToOne: 1, well: false },
    { zoom: 0.99, pixelsToOne: 2, well: true },
    // A zoom of 1 can come out as a hair less.
    { zoom: 0.99999, pixelsToOne: 1, well: true },
    { zoom: 0.5, pixelsToOne: 2, well: true },
    { zoom: 0.49, pixelsToOne: 2, well: false },
  ])(
    "is $well at a zoom of $zoom on a screen of $pixelsToOne pixels to one",
    ({ zoom, pixelsToOne, well }) => {
      vi.stubGlobal("devicePixelRatio", pixelsToOne);
      const pane = clippingBoxAt(document.body, PANE);
      const { frame } = framedBoxAt(
        pane,
        { x: 100, y: 100, width: 400 * zoom, height: 300 * zoom },
        { width: 400, height: 300 },
      );

      expect(
        canvasSelectionShowsWell(frame, {
          x: 20,
          y: 20,
          width: 100,
          height: 50,
        }),
      ).toBe(well);
    },
  );

  // A board that reaches 100px past the pane on every side, and an element of
  // it that reaches so many pixels past one side of the pane.
  it.each(
    [0, 1].flatMap((past) => [
      { side: "left", past, x: 100 - past, y: 200 },
      { side: "right", past, x: 600 + past, y: 200 },
      { side: "top", past, x: 200, y: 100 - past },
      { side: "bottom", past, x: 200, y: 450 + past },
    ]),
  )(
    "with $past window pixels of the element past the pane's $side",
    ({ past, x, y }) => {
      const pane = clippingBoxAt(document.body, PANE);
      const frame = frameAt(pane, { x: 0, y: 0, width: 800, height: 600 });

      expect(
        canvasSelectionShowsWell(frame, { x, y, width: 100, height: 50 }),
      ).toBe(past === 0);
    },
  );

  it("asks only for what the page's own view shows of the element", () => {
    const pane = clippingBoxAt(document.body, PANE);
    const frame = frameAt(pane, { x: 200, y: 200, width: 300, height: 200 });

    expect(
      canvasSelectionShowsWell(frame, {
        x: 250,
        y: 150,
        width: 2000,
        height: 2000,
      }),
    ).toBe(true);
  });

  it.each([12, 40])(
    "is well in a board's own round corner of %i pixels, and keeps it in the picture",
    (radius) => {
      const pane = clippingBoxAt(document.body, PANE);
      const { box, frame } = boardOnCanvasAt(
        pane,
        { x: 200, y: 200, width: 300, height: 200 },
        0,
      );
      box.style.borderTopLeftRadius = `${radius}px`;
      const element = { x: 0, y: 0, width: 100, height: 50 };

      expect(canvasSelectionShowsWell(frame, element)).toBe(true);
      expect(canvasSelectionCaptureRect(frame, element)).toEqual({
        x: 200,
        y: 200,
        width: 120,
        height: 70,
      });
    },
  );

  it("is not well where the round corner of a panel cuts a page that is no board", () => {
    const pane = clippingBoxAt(document.body, PANE);
    const { box, frame } = framedBoxAt(
      pane,
      { x: 200, y: 200, width: 300, height: 200 },
      { width: 300, height: 200 },
    );
    box.style.borderTopLeftRadius = "12px";

    expect(
      canvasSelectionShowsWell(frame, {
        x: 0,
        y: 0,
        width: 100,
        height: 50,
      }),
    ).toBe(false);
  });

  // A board at 1 on its canvas, its element 200 to 300 across and 220 to 270
  // down the window, and one other item of the canvas.
  const ACROSS_IT = { x: 290, y: 260, width: 200, height: 100 };
  const BELOW_IT = { x: 200, y: 290, width: 300, height: 100 };
  it.each([
    {
      what: "a later board over it",
      type: "board",
      z: 2,
      at: ACROSS_IT,
      name: null,
      well: false,
    },
    // The reader's own mark on the canvas is there to be seen with the element.
    {
      what: "a note over it",
      type: "sticky",
      z: 3,
      at: ACROSS_IT,
      name: null,
      well: true,
    },
    {
      what: "a later board's name over it",
      type: "board",
      z: 2,
      at: BELOW_IT,
      name: { x: 200, y: 265, width: 60, height: 25 },
      well: false,
    },
    {
      what: "a later board beside it",
      type: "board",
      z: 2,
      at: BELOW_IT,
      name: null,
      well: true,
    },
    {
      what: "a board behind it",
      type: "board",
      z: 0,
      at: ACROSS_IT,
      name: null,
      well: true,
    },
  ] as const)("is $well with $what", ({ type, z, at, name, well }) => {
    const pane = clippingBoxAt(document.body, PANE);
    const { frame } = boardOnCanvasAt(
      pane,
      { x: 200, y: 200, width: 300, height: 200 },
      1,
    );
    const item = nodeAt(pane, at, type, z);
    if (name !== null) boxAt(item, "div", name);

    expect(
      canvasSelectionShowsWell(frame, {
        x: 0,
        y: 20,
        width: 100,
        height: 50,
      }),
    ).toBe(well);
  });

  it.each([
    {
      where: "over it",
      rect: { x: 250, y: 240, width: 60, height: 20 },
      well: false,
    },
    {
      where: "beside it",
      rect: { x: 250, y: 270, width: 60, height: 20 },
      well: true,
    },
  ])("is $well with a toolbar of the app $where", ({ rect, well }) => {
    const pane = clippingBoxAt(document.body, PANE);
    const frame = frameAt(pane, { x: 200, y: 200, width: 300, height: 200 });
    boxAt(document.body, "div", rect).setAttribute("role", "toolbar");

    // The element is 200 to 300 across and 220 to 270 down the window.
    expect(
      canvasSelectionShowsWell(frame, {
        x: 0,
        y: 20,
        width: 100,
        height: 50,
      }),
    ).toBe(well);
  });

  it.each([
    {
      cover: "a toast",
      attribute: "data-sonner-toast",
      value: "",
      rect: { x: 250, y: 240, width: 60, height: 20 },
    },
    // Centred on the element's corner, so only a quarter of it is over it.
    {
      cover: "a selected board's handle",
      attribute: "class",
      value: "react-flow__resize-control",
      rect: { x: 196, y: 216, width: 8, height: 8 },
    },
  ])("is not well with $cover over it", ({ attribute, value, rect }) => {
    const pane = clippingBoxAt(document.body, PANE);
    const frame = frameAt(pane, { x: 200, y: 200, width: 300, height: 200 });
    boxAt(document.body, "div", rect).setAttribute(attribute, value);

    // The element is 200 to 300 across and 220 to 270 down the window.
    expect(
      canvasSelectionShowsWell(frame, {
        x: 0,
        y: 20,
        width: 100,
        height: 50,
      }),
    ).toBe(false);
  });
});
