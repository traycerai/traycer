import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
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

/** A board among all that its canvas stacks. */
const BOARD = ".react-flow__node-board";

/** The board that a frame is of. A page that is no board has none. */
function boardOnCanvas(frame: HTMLIFrameElement): HTMLElement | null {
  return frame.closest<HTMLElement>(BOARD);
}

/** One of another page of its canvas can stay loaded: hidden, it keeps its box. */
function isBoardShown(board: HTMLElement): boolean {
  return window.getComputedStyle(board).visibility === "visible";
}

function isOnHiddenBoard(frame: HTMLIFrameElement): boolean {
  const board = boardOnCanvas(frame);
  return board !== null && !isBoardShown(board);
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
  if (isOnHiddenBoard(frame)) return null;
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
  return shownPart({
    x: box.x - 20,
    y: box.y - 20,
    width: box.width + 40,
    height: box.height + 40,
  });
}

/**
 * What the app can lay over a board and leaves there for a screenshot: a toolbar,
 * a toast, and the handles of a board that is selected.
 */
const APP_COVERS =
  '[role="toolbar"], [data-sonner-toast], .react-flow__resize-control';

/**
 * The boards that the canvas stacks in front of one, with what they hold, such as
 * a name above the edge. What a reader puts on the canvas is no cover: a circle
 * round an element, or a note on it, is there to be seen with it.
 */
function boardsInFrontOf(frame: HTMLIFrameElement): readonly Element[] {
  const board = boardOnCanvas(frame);
  const boards = board?.parentElement?.querySelectorAll<HTMLElement>(BOARD);
  return Array.from(boards ?? [])
    .filter(
      (other) =>
        isBoardShown(other) &&
        Number(other.style.zIndex) > Number(board?.style.zIndex),
    )
    .flatMap((other) => [other, ...other.querySelectorAll("*")]);
}

/** Boxes that meet can be off by a hair, as can a zoom of 1. */
const HAIR = 0.005;

/**
 * Whether a screenshot is as good a picture of the element as its page could
 * draw. It is when the pane shows all that the page's own view shows of the
 * element, with neither another board nor anything of the app over it, and with at
 * least one pixel of the screen for each of the page's. The reader's own marks on
 * the canvas belong in it.
 */
export function canvasSelectionShowsWell(
  frame: HTMLIFrameElement,
  box: CanvasBox,
): boolean {
  const { clientWidth, clientHeight } = frame;
  const shown = shownArea(frame);
  // One of no size counts as a pixel, as for the crop.
  const element = { ...box, width: box.width || 1, height: box.height || 1 };
  const inPage = clipCanvasBox(element, {
    x: 0,
    y: 0,
    width: clientWidth,
    height: clientHeight,
  });
  if (isOnHiddenBoard(frame) || shown === null || inPage === null) return false;
  const bounds = frame.getBoundingClientRect();
  const zoom = bounds.width / clientWidth;
  const inWindow = transformCanvasBox(inPage, {
    x: bounds.x,
    y: bounds.y,
    scaleX: zoom,
    scaleY: bounds.height / clientHeight,
  });
  const covers = [
    ...document.querySelectorAll(APP_COVERS),
    ...boardsInFrontOf(frame),
  ];
  return (
    covers.every(
      (cover) =>
        clipCanvasBox(cover.getBoundingClientRect(), inWindow) === null,
    ) &&
    zoom * window.devicePixelRatio >= 1 - HAIR &&
    inWindow.x >= shown.x - HAIR &&
    inWindow.y >= shown.y - HAIR &&
    inWindow.x + inWindow.width <= shown.x + shown.width + HAIR &&
    inWindow.y + inWindow.height <= shown.y + shown.height + HAIR
  );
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
