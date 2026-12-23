import { vi } from "vitest";

/**
 * How a test's frame element is drawn: 300 by 200 at this corner, with 5 of
 * border and 10 of padding, so its content runs from 115,65 to 385,235.
 */
const FRAME = { left: 100, top: 50, width: 300, height: 200 };

/**
 * Lays `frame` out as `FRAME`, drawn at `scale` by a transform. jsdom lays
 * nothing out.
 */
export function layOutFrame(frame: HTMLElement, scale: number): void {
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
