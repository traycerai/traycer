import {
  use,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import type { ReactFlowInstance, Viewport } from "@xyflow/react";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import {
  CanvasCommentedSpotContext,
  type CanvasCommentedSpot,
} from "./canvas-commented-spot-context";
import { boardFrame, canvasItemPage, noteFrame } from "./canvas-model";
import type { CanvasFlowNode } from "./canvas-node-context";

/** The spot in canvas coordinates, or `null` where this page does not show it. */
function commentedBox(
  { anchor, selection }: CanvasCommentedSpot,
  { boards, notes }: Pick<CanvasLayoutSnapshot, "boards" | "notes">,
  page: string,
  pages: CanvasLayoutSnapshot["pages"],
): CanvasBox | null {
  if (anchor.kind === "canvas-point") {
    const { noteId } = anchor;
    if (noteId === undefined || !Object.hasOwn(notes, noteId))
      return anchor.page === page
        ? { x: anchor.x, y: anchor.y, width: 0, height: 0 }
        : null;
    // The whole item, where it is now, since all of it is outlined.
    const note = notes[noteId];
    if (canvasItemPage(pages, note) !== page) return null;
    const { x, y, w, h } = noteFrame(note);
    return { x, y, width: w, height: h };
  }
  if (selection === null || !Object.hasOwn(boards, selection.boardPath))
    return null;
  const placed = boards[selection.boardPath];
  if (canvasItemPage(pages, placed) !== page) return null;
  const board = boardFrame(placed);
  const { box } = selection.element;
  return { ...box, x: board.x + box.x, y: board.y + box.y };
}

function sameViewport(a: Viewport, b: Viewport): boolean {
  return a.x === b.x && a.y === b.y && a.zoom === b.zoom;
}

/** Room left between the spot and the edge it was brought in from. */
const EDGE_PX = 16;

/** A pin's size, which hangs down and to the left of the spot it is on. */
const PIN_PX = 24;

/**
 * How far to move `length` px starting at `start` to see it in `room` px: the
 * least that does, and nothing for something that already fills the room.
 */
function shiftIntoRoom(start: number, length: number, room: number): number {
  const toStart = EDGE_PX - start;
  const toEnd = room - EDGE_PX - (start + length);
  const least = Math.min(toStart, toEnd);
  const most = Math.max(toStart, toEnd);
  return Math.min(Math.max(0, least), most);
}

/**
 * Brings the spot of the open comment into view as its box opens and each time
 * the canvas's size changes under it, by the keyboard or by the box growing, or
 * the board in full view takes another size.
 * Once the box closes the canvas goes back to where the reader had it, unless
 * they have moved it meanwhile.
 */
export function useKeepCommentedSpotInView({
  boards,
  notes,
  page,
  pages,
  size,
  fullscreen,
  shownViewport,
  stageRef,
  viewportRef,
  flow,
  takeCamera,
}: {
  readonly boards: CanvasLayoutSnapshot["boards"];
  readonly notes: CanvasLayoutSnapshot["notes"];
  readonly page: string;
  /** Where a board that names no page is. */
  readonly pages: CanvasLayoutSnapshot["pages"];
  readonly size: { readonly width: number; readonly height: number };
  readonly fullscreen: boolean;
  readonly shownViewport: Viewport;
  readonly stageRef: RefObject<HTMLDivElement | null>;
  readonly viewportRef: { readonly current: Viewport };
  readonly flow: ReactFlowInstance<CanvasFlowNode> | null;
  /** Ends any camera move under way, so this one is made from where it is. */
  readonly takeCamera: () => void;
}): void {
  const spot = use(CanvasCommentedSpotContext);
  const box =
    spot === null ? null : commentedBox(spot, { boards, notes }, page, pages);
  const moved = useRef<{ readonly from: Viewport; readonly to: Viewport }>(
    null,
  );
  const putBack = useEffectEvent((): void => {
    const move = moved.current;
    if (move === null) return;
    moved.current = null;
    // First, so that a move of the reader's that is still under way counts.
    takeCamera();
    if (sameViewport(viewportRef.current, move.to))
      void flow?.setViewport(move.from);
  });
  const bringIntoView = useEffectEvent((target: CanvasBox): void => {
    const stage = stageRef.current;
    if (stage === null || flow === null) return;
    if (!fullscreen) takeCamera();
    const { x, y, zoom } = fullscreen ? shownViewport : viewportRef.current;
    const pin = target.width === 0 ? PIN_PX : 0;
    const moveX = shiftIntoRoom(
      target.x * zoom + x - stage.scrollLeft - pin,
      target.width * zoom + pin,
      size.width,
    );
    const moveY = shiftIntoRoom(
      target.y * zoom + y - stage.scrollTop,
      target.height * zoom + pin,
      size.height,
    );
    if (fullscreen) stage.scrollBy(-moveX, -moveY);
    else if (moveX !== 0 || moveY !== 0) {
      const before = { x, y, zoom };
      const to = { x: x + moveX, y: y + moveY, zoom };
      const last = moved.current;
      moved.current = {
        from:
          last !== null && sameViewport(before, last.to) ? last.from : before,
        to,
      };
      void flow.setViewport(to);
    }
  });
  const follow = useEffectEvent((): void => {
    if (box === null) putBack();
    else bringIntoView(box);
  });
  // By where the spot is, so that somebody else's change to another part of
  // the canvas does not bring back a reader who has moved away from it.
  const spotKey =
    box === null ? null : [box.x, box.y, box.width, box.height].join();
  const fullscreenZoom = fullscreen ? shownViewport.zoom : null;
  useLayoutEffect(() => {
    follow();
  }, [spotKey, size, fullscreenZoom, flow]);
}
