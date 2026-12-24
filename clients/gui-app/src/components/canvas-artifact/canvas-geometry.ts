import { parse } from "culori";
import { getStrokeOutlinePoints, getStrokePoints } from "perfect-freehand";
import { z } from "zod";
import type { CanvasNote } from "@traycer/protocol/persistence/epic/canvas-layout";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import {
  NO_WORDS,
  noteDimensions,
  TITLE_FONT_SIZE,
  titleLine,
  type CanvasPoint,
  type CanvasTool,
  type PlacedNote,
} from "./canvas-model";

export interface CanvasStroke {
  readonly start: CanvasPoint;
  readonly end: CanvasPoint;
  readonly points: readonly [number, number, number][];
}
const pointsSchema = z
  .array(z.tuple([z.number(), z.number(), z.number()]))
  .max(20000);
const PEN = {
  thinning: 0.5,
  smoothing: 0.5,
  streamline: 0.5,
  simulatePressure: true,
} as const;
/**
 * A pen stroke as it is painted: the smoothed line through its points, which
 * stops short of where a fast hand let go, and the box it was drawn in.
 */
function penStroke(points: string | undefined, size: number) {
  let raw: unknown;
  try {
    raw = JSON.parse(points ?? "[]");
  } catch {
    return null;
  }
  const parsed = pointsSchema.safeParse(raw);
  if (!parsed.success || parsed.data.length === 0) return null;
  return {
    line: getStrokePoints(parsed.data, { ...PEN, size }),
    width: Math.max(12, ...parsed.data.map((point) => point[0])),
    height: Math.max(12, ...parsed.data.map((point) => point[1])),
  };
}
export function penOutline(
  points: string | undefined,
  size: number,
): { path: string; width: number; height: number } {
  const stroke = penStroke(points, size);
  if (stroke === null) return { path: "", width: 1, height: 1 };
  const outline = getStrokeOutlinePoints(stroke.line, { ...PEN, size });
  return {
    path:
      outline.length === 0
        ? ""
        : `M ${outline.map((point) => point.join(",")).join(" L ")} Z`,
    width: stroke.width,
    height: stroke.height,
  };
}
export function noteFromStroke(
  tool: Exclude<CanvasTool, "select" | "hand" | "comment">,
  stroke: CanvasStroke,
): CanvasNote {
  if (tool === "pen") return penFromStroke(stroke);
  const x = Math.min(stroke.start.x, stroke.end.x),
    y = Math.min(stroke.start.y, stroke.end.y);
  const width = Math.abs(stroke.end.x - stroke.start.x),
    height = Math.abs(stroke.end.y - stroke.start.y);
  const defaultWidth = tool === "title" ? 320 : 200;
  const defaultHeight = tool === "title" ? 64 : 160;
  const note: CanvasNote = {
    type: tool,
    x,
    y,
    w: Math.max(12, width < 5 ? defaultWidth : width),
    h: Math.max(12, height < 5 ? defaultHeight : height),
  };
  if (tool === "line" || tool === "arrow")
    return {
      ...note,
      x: stroke.start.x,
      y: stroke.start.y,
      x2: stroke.end.x,
      y2: stroke.end.y,
      w: Math.max(12, width),
      h: Math.max(12, height),
    };
  if (tool === "sticky" || tool === "title") note.text = "";
  return note;
}
function penFromStroke(stroke: CanvasStroke): CanvasNote {
  const x = Math.min(...stroke.points.map((point) => point[0])),
    y = Math.min(...stroke.points.map((point) => point[1]));
  const w = Math.max(
    12,
    Math.max(...stroke.points.map((point) => point[0])) - x,
  );
  const h = Math.max(
    12,
    Math.max(...stroke.points.map((point) => point[1])) - y,
  );
  return {
    type: "pen",
    x,
    y,
    w,
    h,
    size: 4,
    points: JSON.stringify(
      stroke.points.map((point) => [point[0] - x, point[1] - y, point[2]]),
    ),
  };
}
export interface NoteResizeFrame {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
/** Endpoints are canvas coordinates; resizing preserves the arrow's direction. */
export function resizedNote(
  note: CanvasNote,
  frame: NoteResizeFrame,
): CanvasNote {
  const patch: CanvasNote = {
    x: frame.x,
    y: frame.y,
    w: frame.width,
    h: frame.height,
  };
  if (note.type !== "line" && note.type !== "arrow") return patch;
  const horizontal = resizeAxis(note.x ?? 0, note.x2, frame.x, frame.width);
  const vertical = resizeAxis(note.y ?? 0, note.y2, frame.y, frame.height);
  return {
    ...patch,
    x: horizontal.start,
    x2: horizontal.end,
    y: vertical.start,
    y2: vertical.end,
  };
}
function resizeAxis(
  start: number,
  end: number | undefined,
  origin: number,
  size: number,
): { start: number; end: number } {
  if (end === start) return { start: origin, end: origin };
  return (end ?? start + size) < start
    ? { start: origin + size, end: origin }
    : { start: origin, end: origin + size };
}
function lineAxis(
  start: number,
  end: number | undefined,
  size: number,
): { start: number; end: number } {
  const endpoint = end ?? start + size;
  const origin = Math.min(start, endpoint);
  return { start: start - origin, end: endpoint - origin };
}
/** A line's two ends, in the drawing of its box. */
interface LineEnds {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}
export function lineEnds(note: CanvasNote): LineEnds {
  const horizontal = lineAxis(note.x ?? 0, note.x2, note.w ?? 200);
  const vertical = lineAxis(note.y ?? 0, note.y2, note.h ?? 160);
  return {
    x1: horizontal.start,
    y1: vertical.start,
    x2: horizontal.end,
    y2: vertical.end,
  };
}
/**
 * What an arrow covers from end to end: its line, or its head where that starts
 * further back than a short line does. With no line to follow, the browser
 * draws the head pointing right.
 */
export function arrowReach(ends: LineEnds, headLength: number): LineEnds {
  const { x1, y1, x2, y2 } = ends;
  const length = Math.hypot(x2 - x1, y2 - y1);
  if (length >= headLength) return ends;
  if (length === 0) return { ...ends, x1: x2 - headLength };
  const share = headLength / length;
  return { ...ends, x1: x2 - (x2 - x1) * share, y1: y2 - (y2 - y1) * share };
}
/** An oval's curve, in the drawing of its box. */
export function ovalCurve(note: CanvasNote): {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
} {
  const { width, height } = noteDimensions(note);
  return {
    cx: width / 2,
    cy: height / 2,
    rx: Math.max(1, width / 2 - 2),
    ry: Math.max(1, height / 2 - 2),
  };
}
function paintsNothing(color: string): boolean {
  return color.trim().toLowerCase() === "none" || parse(color)?.alpha === 0;
}
/** Whether a mark paints anything: one with no colour, width or length does not. */
export function showsInk(note: CanvasNote): boolean {
  if (note.size !== undefined && note.size <= 0) return false;
  if (note.color !== undefined && paintsNothing(note.color)) return false;
  if (note.type !== "line") return true;
  const { x1, y1, x2, y2 } = lineEnds(note);
  return x1 !== x2 || y1 !== y2;
}
/**
 * Where the words of a Text are painted in its box, which can be far wider: at
 * its top left, inside its padding, and smaller where they would not fit
 * (`CanvasTextNote`). Null where the browser cannot measure text.
 */
function titleWords(note: CanvasNote): CanvasBox | null {
  const measuring = document.createElement("canvas").getContext("2d");
  if (measuring === null) return null;
  const size = note.size ?? TITLE_FONT_SIZE;
  const root = getComputedStyle(document.documentElement);
  const family = root.getPropertyValue("--traycer-font-heading");
  measuring.font = `600 ${size}px ${family}`;
  const { width } = measuring.measureText(titleLine(note.text) || NO_WORDS);
  const padding = 0.25 * Number.parseFloat(root.fontSize);
  const room = noteDimensions(note).width - 2 * padding;
  const shrink = Math.min(1, room / width);
  const lineHeight = 1.5;
  return {
    x: padding,
    y: padding,
    width: width * shrink,
    height: size * shrink * lineHeight,
  };
}
/** What of a drawn item's box its outline goes around: all, or a Text's words. */
export function noteOutline(note: CanvasNote): CanvasBox {
  const words = note.type === "title" ? titleWords(note) : null;
  return words ?? { x: 0, y: 0, ...noteDimensions(note) };
}
/**
 * Where a drawn item's comment pin sits: the top right corner of its box, as a
 * board's element has it. The corner of a line's, an oval's or a pen stroke's
 * box can be far from anything drawn, so there the pin sits on the ink. A
 * Text's pin sits at the end of its words.
 */
export function notePinSpot({ note, frame }: PlacedNote): CanvasPoint {
  if (note.type === "title") {
    const words = noteOutline(note);
    return { x: frame.x + words.x + words.width, y: frame.y + words.y };
  }
  let share = pinShares.get(note);
  if (share === undefined) {
    share = pinShareOfBox(note);
    pinShares.set(note, share);
  }
  return { x: frame.x + frame.w * share.x, y: frame.y + frame.h * share.y };
}
/**
 * The pin's place as a share of the item's box. A drag moves the box on every
 * frame and leaves the item as it is, and a long pen stroke is slow to read
 * again. An edit gives the item a new object, which starts over.
 */
const pinShares = new WeakMap<CanvasNote, CanvasPoint>();
function pinShareOfBox(note: CanvasNote): CanvasPoint {
  const { width, height } = noteDimensions(note);
  if (note.type === "line" || note.type === "arrow") {
    const { x1, y1, x2, y2 } = lineEnds(note);
    return { x: (x1 + x2) / 2 / width, y: (y1 + y2) / 2 / height };
  }
  if (note.type === "oval") {
    const { cx, cy, rx, ry } = ovalCurve(note);
    return {
      x: (cx + rx * Math.SQRT1_2) / width,
      y: (cy - ry * Math.SQRT1_2) / height,
    };
  }
  if (note.type === "pen") {
    const stroke = penStroke(note.points, note.size ?? 4);
    const end = stroke?.line.at(-1)?.point;
    if (stroke !== null && end !== undefined)
      return { x: end[0] / stroke.width, y: end[1] / stroke.height };
  }
  return { x: 1, y: 0 };
}
