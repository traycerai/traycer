import { CANVAS_PICTURE, type CanvasBox } from "@/lib/sandbox/canvas-bridge";
import { shownArea } from "./shown-area";

export interface CanvasFrameTransform {
  readonly x: number;
  readonly y: number;
  readonly scaleX: number;
  readonly scaleY: number;
}

export function transformCanvasBox(
  box: CanvasBox,
  transform: CanvasFrameTransform,
): CanvasBox {
  return {
    x: transform.x + box.x * transform.scaleX,
    y: transform.y + box.y * transform.scaleY,
    width: box.width * transform.scaleX,
    height: box.height * transform.scaleY,
  };
}

export function clipCanvasBox(
  box: CanvasBox,
  viewport: CanvasBox,
): CanvasBox | null {
  const x = Math.max(box.x, viewport.x);
  const y = Math.max(box.y, viewport.y);
  const right = Math.min(box.x + box.width, viewport.x + viewport.width);
  const bottom = Math.min(box.y + box.height, viewport.y + viewport.height);
  return right > x && bottom > y
    ? { x, y, width: right - x, height: bottom - y }
    : null;
}

/**
 * The window region a screenshot of the selected element covers: the box with
 * some page around it for context, in window coordinates, clipped to what of
 * the board shows in its pane, so that nothing beside the pane, which can be
 * another task's or another person's, gets into the picture. `null` when none
 * of the element itself shows.
 */
export function canvasSelectionCaptureRect(
  frame: HTMLIFrameElement,
  box: CanvasBox,
): CanvasBox | null {
  const { clientWidth, clientHeight } = frame;
  const shown = shownArea(frame);
  if (clientWidth === 0 || clientHeight === 0 || shown === null) return null;
  const bounds = frame.getBoundingClientRect();
  const shownPart = (part: CanvasBox): CanvasBox | null => {
    const inPage = clipCanvasBox(part, {
      x: 0,
      y: 0,
      width: clientWidth,
      height: clientHeight,
    });
    return inPage === null
      ? null
      : clipCanvasBox(
          transformCanvasBox(inPage, {
            x: bounds.x,
            y: bounds.y,
            scaleX: bounds.width / clientWidth,
            scaleY: bounds.height / clientHeight,
          }),
          shown,
        );
  };
  // An element can have no width or height of its own, as one that only holds
  // placed boxes. It counts as one pixel there, and would never show otherwise.
  const element = {
    ...box,
    width: box.width === 0 ? 1 : box.width,
    height: box.height === 0 ? 1 : box.height,
  };
  if (shownPart(element) === null) return null;
  const { margin } = CANVAS_PICTURE;
  return shownPart({
    x: box.x - margin,
    y: box.y - margin,
    width: box.width + 2 * margin,
    height: box.height + 2 * margin,
  });
}

/** Four transparent shields leave only the selected element available to text drag. */
export function canvasSelectionShields(
  selection: CanvasBox | null,
  width: number,
  height: number,
): readonly CanvasBox[] {
  const viewport = { x: 0, y: 0, width, height };
  const box = selection === null ? null : clipCanvasBox(selection, viewport);
  if (box === null) return [viewport];
  return [
    { x: 0, y: 0, width, height: box.y },
    { x: 0, y: box.y, width: box.x, height: box.height },
    {
      x: box.x + box.width,
      y: box.y,
      width: width - box.x - box.width,
      height: box.height,
    },
    { x: 0, y: box.y + box.height, width, height: height - box.y - box.height },
  ].filter((rect) => rect.width > 0 && rect.height > 0);
}
