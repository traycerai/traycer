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

/** How far past its box a note's `shadow-sm` can show. */
const SHADOW_REACH = 4;

/** The longest edge of the unseen picture that the marks are painted into. */
const LONGEST_EDGE = 1000;

const grown = (box: CanvasBox, by: number): CanvasBox => ({
  x: box.x - by,
  y: box.y - by,
  width: box.width + 2 * by,
  height: box.height + 2 * by,
});

/**
 * How far letters can paint past the line that they are set on, which says only
 * how the font lays them out: accents and tails go above and below it. They count
 * from its nearest edge, as the line they stand on is somewhere between the two.
 * To the sides each letter counts, as a line can begin and end with any.
 */
function inkPastLine(
  context: OffscreenCanvasRenderingContext2D,
  words: Element,
): { readonly aside: number; readonly above: number; readonly below: number } {
  const { fontStyle, fontWeight, fontSize, fontFamily } =
    window.getComputedStyle(words);
  context.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
  const text = words.textContent;
  const whole = context.measureText(text);
  const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let aside = 0;
  for (const letter of new Set(
    Array.from(letters.segment(text), ({ segment }) => segment),
  )) {
    const ink = context.measureText(letter);
    aside = Math.max(
      aside,
      ink.actualBoundingBoxLeft,
      ink.actualBoundingBoxRight - ink.width,
    );
  }
  return {
    aside,
    above: Math.max(0, whole.actualBoundingBoxAscent),
    below: Math.max(0, whole.actualBoundingBoxDescent),
  };
}

/**
 * What a mark that is no line covers, by where the canvas has it laid out: words
 * can hang out of their box, and how they are set is for the whole app to say.
 * `null` where it has no lines of it, as on a page that is not on show, or in a
 * field that is being typed in.
 */
function boxesOf(
  context: OffscreenCanvasRenderingContext2D,
  canvas: Element | null,
  id: string,
  { note, frame }: PlacedNote,
): readonly CanvasBox[] | null {
  if (isInkNote(note)) return [];
  if (note.type === "image")
    return [{ x: frame.x, y: frame.y, width: frame.w, height: frame.h }];
  const node = canvas?.querySelector(`[data-id="note:${CSS.escape(id)}"]`);
  const box = node?.querySelector("[data-canvas-note-box]");
  const words = node?.querySelector("[data-canvas-note-text]");
  const place = node?.getBoundingClientRect();
  if (!box || !words || !place?.width) return null;
  const inWords = document.createRange();
  inWords.selectNodeContents(words);
  const lines = Array.from(inWords.getClientRects());
  if (lines.length === 0) return null;
  const scale = place.width / frame.w;
  const onCanvas = ({ x, y, width, height }: DOMRect): CanvasBox => ({
    x: frame.x + (x - place.x) / scale,
    y: frame.y + (y - place.y) / scale,
    width: width / scale,
    height: height / scale,
  });
  const { aside, above, below } = inkPastLine(context, words);
  const covered = lines.map((line) => {
    const { x, y, width, height } = onCanvas(line);
    return {
      x: x - aside,
      y: y - above,
      width: width + 2 * aside,
      height: height + above + below,
    };
  });
  // A title shows nothing but its words.
  return note.type === "title"
    ? covered
    : [...covered, grown(onCanvas(box.getBoundingClientRect()), SHADOW_REACH)];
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
function isCovered(
  marks: ReadonlyMap<string, PlacedNote>,
  canvas: Element | null,
  area: CanvasBox,
): boolean {
  const scale = Math.min(1, LONGEST_EDGE / Math.max(area.width, area.height));
  const width = Math.ceil(area.width * scale);
  const height = Math.ceil(area.height * scale);
  const context = new OffscreenCanvas(width, height).getContext("2d");
  if (context === null) return true;
  context.scale(scale, scale);
  context.translate(-area.x, -area.y);
  for (const [id, mark] of marks) {
    const boxes = boxesOf(context, canvas, id, mark);
    if (boxes === null) return true;
    for (const { x, y, width: across, height: down } of boxes)
      context.fillRect(x, y, across, down);
  }
  for (const mark of marks.values()) {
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
  // A pixel of the screen more on each side, which is many of the canvas's where
  // that is zoomed out: no two painters round a mark's edge the same.
  const zoom = shown.getBoundingClientRect().width / shown.clientWidth;
  const pixel = Math.max(1, 1 / (zoom * window.devicePixelRatio));
  return isCovered(notes, shown.closest(".react-flow"), grown(area, pixel));
}
