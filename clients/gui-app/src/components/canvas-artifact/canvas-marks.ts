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
import { stickyBoxes, titleWords } from "./canvas-title-fit";

/** How far past its box a sticky note's `shadow-sm` can show. */
const SHADOW_REACH = 4;

/** The longest edge of the unseen picture that the marks are painted into. */
const LONGEST_EDGE = 1000;

const grown = (box: CanvasBox, by: number): CanvasBox => ({
  x: box.x - by,
  y: box.y - by,
  width: box.width + 2 * by,
  height: box.height + 2 * by,
});

/** What the marks that are no lines cover on their canvas. */
function boxesOf(marks: readonly PlacedNote[]): readonly CanvasBox[] {
  const notes = marks.filter(
    ({ note }) => (note.type ?? "sticky") === "sticky",
  );
  const others = marks.flatMap(({ note, frame }): readonly CanvasBox[] => {
    const { x, y, w, h } = frame;
    if (note.type === "image") return [{ x, y, width: w, height: h }];
    if (note.type !== "title") return [];
    const words = titleWords(note, w, undefined);
    return [{ ...words, x: x + words.x, y: y + words.y }];
  });
  return [...stickyBoxes(notes), ...others];
}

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

/** Whether any of these marks covers any of an area of their canvas. */
function isCovered(marks: readonly PlacedNote[], area: CanvasBox): boolean {
  const scale = Math.min(1, LONGEST_EDGE / Math.max(area.width, area.height));
  const width = Math.ceil(area.width * scale);
  const height = Math.ceil(area.height * scale);
  const context = new OffscreenCanvas(width, height).getContext("2d");
  if (context === null) return true;
  context.scale(scale, scale);
  context.translate(-area.x, -area.y);
  for (const box of boxesOf(marks)) {
    const covered = grown(box, SHADOW_REACH);
    context.fillRect(covered.x, covered.y, covered.width, covered.height);
  }
  for (const mark of marks) {
    if (!isInkNote(mark.note) || !showsInk(mark.note)) continue;
    context.save();
    paintInk(context, mark);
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
  { view }: CanvasFrameRegistry,
  boardPath: string,
  box: CanvasBox,
): boolean {
  if (view === null) return true;
  // An html artifact lies on no canvas.
  if (view.page === null) return false;
  const page = view.placedBoards.get(boardPath)?.page;
  if (page === undefined) return true;
  const { boards, notes } = view.placedOn(page);
  const frame = boards.get(boardPath)?.frame;
  if (frame === undefined) return true;
  const inPage = clipCanvasBox(grown(box, CANVAS_PICTURE.margin), {
    x: 0,
    y: 0,
    width: frame.w,
    height: frame.h,
  });
  if (inPage === null) return true;
  const area = { ...inPage, x: frame.x + inPage.x, y: frame.y + inPage.y };
  // A pixel more on each side: no two painters round a mark's edge the same.
  return isCovered([...notes.values()], grown(area, 1));
}
