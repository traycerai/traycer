import { vi } from "vitest";

/**
 * How a test's frame element is drawn: 300 by 200 at this corner, with 5 of
 * border and 10 of padding, so its content runs from 115,65 to 385,235.
 */
const FRAME = { left: 100, top: 50, width: 300, height: 200 };

/**
 * Where a point of the layout viewport is in a frame's border box, in the
 * frame's own pixels: `[a, b, c, d, e, f, g, h]` has
 * `x = (a X + b Y + c) / (g X + h Y + 1)` and
 * `y = (d X + e Y + f) / (g X + h Y + 1)`.
 */
export type InverseMatrix = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

const matrices = new WeakMap<Element, InverseMatrix>();

let pageZoom = 1;

/** Has the desktop zoom the page by `zoom`, until a frame is laid out again. */
export function zoomPage(zoom: number): void {
  pageZoom = zoom;
}

/** The matrix of a frame that is only moved and enlarged into its box. */
function uprightMatrix(frame: HTMLElement): InverseMatrix {
  const box = frame.getBoundingClientRect();
  const across = frame.offsetWidth / box.width;
  const down = frame.offsetHeight / box.height;
  return [across, 0, -box.left * across, 0, down, -box.top * down, 0, 0];
}

/**
 * A pointer event's place in what hears it, as Chromium tells it: the place a
 * script gave it is taken as multiplied by the page's zoom. In a frame it is
 * from the padding edge, enlarged by the frame's CSS zoom.
 */
function offsetIn(event: PointerEvent, axis: "x" | "y"): number {
  const clientX = event.clientX / pageZoom;
  const clientY = event.clientY / pageZoom;
  const frame = event.currentTarget;
  if (frame === document) return axis === "x" ? clientX : clientY;
  if (!(frame instanceof HTMLElement)) return NaN;
  const [a, b, c, d, e, f, g, h] = matrices.get(frame) ?? uprightMatrix(frame);
  const depth = g * clientX + h * clientY + 1;
  const inBox =
    axis === "x"
      ? (a * clientX + b * clientY + c) / depth - frame.clientLeft
      : (d * clientX + e * clientY + f) / depth - frame.clientTop;
  return inBox * frame.currentCSSZoom;
}

/** jsdom tells no event's place in its target. */
function placePointerEvents(): void {
  for (const [name, axis] of [
    ["offsetX", "x"],
    ["offsetY", "y"],
  ] as const)
    Object.defineProperty(PointerEvent.prototype, name, {
      configurable: true,
      get(this: PointerEvent) {
        return offsetIn(this, axis);
      },
    });
}

/** Draws `frame` in `box` as `matrix` has it, turned, slanted or in depth. */
export function transformFrame(
  frame: HTMLElement,
  box: DOMRect,
  matrix: InverseMatrix,
): void {
  vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(box);
  matrices.set(frame, matrix);
}

/**
 * Lays `frame` out as `FRAME`, drawn at `scale` by a transform. jsdom lays
 * nothing out.
 */
export function layOutFrame(frame: HTMLElement, scale: number): void {
  placePointerEvents();
  zoomPage(1);
  matrices.delete(frame);
  frame.style.paddingTop = "10px";
  frame.style.paddingRight = "10px";
  frame.style.paddingBottom = "10px";
  frame.style.paddingLeft = "10px";
  for (const [name, value] of [
    ["offsetWidth", FRAME.width],
    ["offsetHeight", FRAME.height],
    ["clientLeft", 5],
    ["clientTop", 5],
    ["clientWidth", FRAME.width - 10],
    ["clientHeight", FRAME.height - 10],
    ["currentCSSZoom", 1],
  ] as const)
    Object.defineProperty(frame, name, { configurable: true, value });
  vi.spyOn(frame, "getBoundingClientRect").mockReturnValue(
    new DOMRect(
      FRAME.left,
      FRAME.top,
      FRAME.width * scale,
      FRAME.height * scale,
    ),
  );
}

/** jsdom has no `elementFromPoint`: has `root` find `found` at one point. */
export function findAt(
  root: Document | ShadowRoot,
  found: Element,
  x: number,
  y: number,
) {
  const elementFromPoint = vi.fn((atX: number, atY: number) =>
    atX === x && atY === y ? found : null,
  );
  Object.defineProperty(root, "elementFromPoint", {
    configurable: true,
    value: elementFromPoint,
  });
  return elementFromPoint;
}
