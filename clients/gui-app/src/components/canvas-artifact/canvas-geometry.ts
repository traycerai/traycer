import { getStroke } from "perfect-freehand";
import { z } from "zod";
import type { CanvasNote } from "@traycer/protocol/persistence/epic/canvas-layout";
import type { CanvasPoint, CanvasTool, PlacedNote } from "./canvas-model";

export interface CanvasStroke {
  readonly start: CanvasPoint;
  readonly end: CanvasPoint;
  readonly points: readonly [number, number, number][];
}
const pointsSchema = z
  .array(z.tuple([z.number(), z.number(), z.number()]))
  .max(20000);
/** A pen stroke's points, and the box they were drawn in. */
function penStroke(points: string | undefined): {
  points: z.infer<typeof pointsSchema>;
  width: number;
  height: number;
} | null {
  let raw: unknown;
  try {
    raw = JSON.parse(points ?? "[]");
  } catch {
    return null;
  }
  const parsed = pointsSchema.safeParse(raw);
  if (!parsed.success || parsed.data.length === 0) return null;
  return {
    points: parsed.data,
    width: Math.max(12, ...parsed.data.map((point) => point[0])),
    height: Math.max(12, ...parsed.data.map((point) => point[1])),
  };
}
export function penOutline(
  points: string | undefined,
  size: number,
): { path: string; width: number; height: number } {
  const stroke = penStroke(points);
  if (stroke === null) return { path: "", width: 1, height: 1 };
  const outline = getStroke(stroke.points, {
    size,
    thinning: 0.5,
    smoothing: 0.5,
    streamline: 0.5,
    simulatePressure: true,
  });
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
/**
 * Where a drawn item's comment pin sits: the top right corner of its box, as a
 * board's element has it. The corner of a line's, an oval's or a pen stroke's
 * box can be far from anything drawn, so there the pin sits on the ink.
 */
export function notePinSpot({ note, frame }: PlacedNote): CanvasPoint {
  const share = pinShareOfBox(note);
  return { x: frame.x + frame.w * share.x, y: frame.y + frame.h * share.y };
}
function pinShareOfBox(note: CanvasNote): CanvasPoint {
  const corner = { x: 1, y: 0 };
  if (note.type === "line" || note.type === "arrow") return { x: 0.5, y: 0.5 };
  if (note.type === "oval")
    return { x: (1 + Math.SQRT1_2) / 2, y: (1 - Math.SQRT1_2) / 2 };
  if (note.type !== "pen") return corner;
  const stroke = penStroke(note.points);
  const end = stroke?.points.at(-1);
  return stroke === null || end === undefined
    ? corner
    : { x: end[0] / stroke.width, y: end[1] / stroke.height };
}
