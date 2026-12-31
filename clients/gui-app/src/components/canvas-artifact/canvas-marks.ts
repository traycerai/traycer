import { CANVAS_PICTURE, type CanvasBox } from "@/lib/sandbox/canvas-bridge";
import type { CanvasFrameRegistry } from "./canvas-frame-registry";
import {
  ARROW_HEAD,
  lineEnds,
  ovalCurve,
  penOutline,
  rectOutline,
  showsInk,
} from "./canvas-geometry";
import { isInkNote, noteDimensions, type PlacedNote } from "./canvas-model";
import { clipCanvasBox } from "./canvas-selection-geometry";
import { CANVAS_STRETCHED_ATTRIBUTE } from "./canvas-wheel";

/** The longest edge of the unseen picture that the marks are painted into. */
const LONGEST_EDGE = 1000;

const grown = (box: CanvasBox, by: number): CanvasBox => ({
  x: box.x - by,
  y: box.y - by,
  width: box.width + 2 * by,
  height: box.height + 2 * by,
});

/** Paints a line where `CanvasNoteContent` has it. */
function paintInk(
  context: OffscreenCanvasRenderingContext2D,
  { note, frame }: PlacedNote,
): void {
  const pen =
    note.type === "pen" ? penOutline(note.points, note.size ?? 4) : null;
  // A resize stretches the drawing, and its lines with it.
  const { width, height } = pen ?? noteDimensions(note);
  context.translate(frame.x, frame.y);
  context.scale(frame.w / width, frame.h / height);
  if (pen !== null) {
    context.fill(new Path2D(pen.path));
    return;
  }
  const stroke = note.size ?? 2;
  const line = new Path2D();
  if (note.type === "rect") {
    const { x, y, width: across, height: down, rx } = rectOutline(note);
    line.roundRect(x, y, across, down, rx);
  } else if (note.type === "oval") {
    const { cx, cy, rx, ry } = ovalCurve(note);
    line.ellipse(cx, cy, rx, ry, 0, 0, 2 * Math.PI);
  } else {
    const { x1, y1, x2, y2 } = lineEnds(note);
    line.moveTo(x1, y1);
    line.lineTo(x2, y2);
    if (note.type === "arrow") {
      const head = new Path2D();
      head.addPath(
        new Path2D(ARROW_HEAD.path),
        new DOMMatrix()
          .translate(x2, y2)
          .rotateFromVector(x2 - x1, y2 - y1)
          .scale(stroke)
          .translate(-ARROW_HEAD.length, -ARROW_HEAD.width / 2),
      );
      context.fill(head);
    }
  }
  context.lineWidth = stroke;
  context.stroke(line);
}

/** Whether any of these lines covers any of an area of their canvas. */
function isCovered(lines: readonly PlacedNote[], area: CanvasBox): boolean {
  const scale = Math.min(1, LONGEST_EDGE / Math.max(area.width, area.height));
  const width = Math.ceil(area.width * scale);
  const height = Math.ceil(area.height * scale);
  const context = new OffscreenCanvas(width, height).getContext("2d");
  if (context === null) return true;
  context.scale(scale, scale);
  context.translate(-area.x, -area.y);
  for (const line of lines) {
    if (!showsInk(line.note)) continue;
    context.save();
    paintInk(context, line);
    context.restore();
  }
  const { data } = context.getImageData(0, 0, width, height);
  return new Uint32Array(data.buffer).some((pixel) => pixel !== 0);
}

/**
 * Whether a mark that a reader put on the canvas covers any of the picture that
 * a board's page draws of an element, by the element's box in that page. The
 * page knows nothing of the marks, and a picture without them would be of
 * something that the reader does not see.
 */
export function isPictureMarked(
  registry: CanvasFrameRegistry,
  boardPath: string,
  box: CanvasBox,
): boolean {
  const { view } = registry;
  if (view === null) return true;
  // An html artifact lies on no canvas.
  if (view.page === null) return false;
  const page = view.placedBoards.get(boardPath)?.page;
  if (page === undefined) return true;
  const { boards, notes } = view.placedOn(page);
  const frame = boards.get(boardPath)?.frame;
  if (frame === undefined) return true;
  const marks = [...notes.values()];
  // The others have words, a picture in what it says when it cannot be shown. No
  // one can tell from where words are laid out how far a font paints them past
  // that, so such a mark counts wherever it is.
  if (!marks.every(({ note }) => isInkNote(note))) return true;
  const inPage = clipCanvasBox(grown(box, CANVAS_PICTURE.margin), {
    x: 0,
    y: 0,
    width: frame.w,
    height: frame.h,
  });
  if (inPage === null) return true;
  const area = { ...inPage, x: frame.x + inPage.x, y: frame.y + inPage.y };
  const { frame: shown } = registry.get(boardPath);
  if (shown === null) return true;
  // A zoom stretches the lines' soft edges with the rest, over what they are not
  // painted on.
  const isStretched = shown.closest(`[${CANVAS_STRETCHED_ATTRIBUTE}]`) !== null;
  if (isStretched && marks.length > 0) return true;
  // A pixel of the screen more on each side, which is many of the canvas's where
  // that is zoomed out: no two painters round a mark's edge the same.
  const zoom = shown.getBoundingClientRect().width / shown.clientWidth;
  const pixel = Math.max(1, 1 / (zoom * window.devicePixelRatio));
  return isCovered(marks, grown(area, pixel));
}
