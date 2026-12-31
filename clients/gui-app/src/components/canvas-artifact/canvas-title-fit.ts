import { useMemo, useSyncExternalStore } from "react";
import type { CanvasNote } from "@traycer/protocol/persistence/epic/canvas-layout";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import { cn } from "@/lib/utils";
import { NO_WORDS, TITLE_FONT_SIZE, titleLine } from "./canvas-model";

/** The room a Text keeps around its words, in canvas pixels. */
export const TITLE_PADDING = 4;
/** The type a Text's one line is set in. */
export const TITLE_TYPE_CLASS =
  "font-heading font-semibold leading-normal whitespace-pre";
const TITLE_LINE_HEIGHT = 1.5;

/** The size a Text's line is drawn at: its own, or what fits it in the box. */
export function fittedTitleSize(
  size: number,
  lineWidth: number,
  room: number,
): number {
  return size * Math.min(1, room / lineWidth);
}

/**
 * How wide each Text's line is at its own size. The Text on screen keeps this
 * right as its font loads or changes; one not drawn yet, as on another page, is
 * measured once.
 */
const lineWidths = new WeakMap<CanvasNote, number>();
let lineWidthRevision = 0;
const lineWidthListeners = new Set<() => void>();
export function setTitleLineWidth(note: CanvasNote, width: number): void {
  const known = lineWidths.get(note);
  if (known === width) return;
  lineWidths.set(note, width);
  lineWidthRevision += 1;
  if (known === undefined) return;
  lineWidthListeners.forEach((listener) => listener());
}
function onLineWidthChange(listener: () => void): () => void {
  lineWidthListeners.add(listener);
  return () => lineWidthListeners.delete(listener);
}
export function useTitleWidth(note: CanvasNote | null): number | undefined {
  return useSyncExternalStore(onLineWidthChange, () =>
    note === null ? undefined : lineWidths.get(note),
  );
}

export type TitleWidths = ReadonlyMap<CanvasNote, number | undefined>;

// Keep only the titles with a visible pin. Missing measurements are filled
// by titleWords during layout, never by a store notification.
function widthReader(titles: readonly CanvasNote[]) {
  let previous: TitleWidths | undefined;
  let checked = -1;
  return () => {
    // A pan changes the viewport, never the measured widths. Compare once
    // per snapshot read and visit titles only after a measurement changed.
    if (previous !== undefined && checked === lineWidthRevision)
      return previous;
    if (
      previous === undefined ||
      titles.some((note) => previous?.get(note) !== lineWidths.get(note))
    ) {
      previous = new Map(titles.map((note) => [note, lineWidths.get(note)]));
    }
    checked = lineWidthRevision;
    return previous;
  };
}

export function useTitleWidths(titles: readonly CanvasNote[]): TitleWidths {
  const read = useMemo(() => widthReader(titles), [titles]);
  return useSyncExternalStore(onLineWidthChange, read);
}

function titleLineWidth(note: CanvasNote): number {
  const known = lineWidths.get(note);
  if (known !== undefined) return known;
  const line = document.createElement("span");
  line.className = cn(TITLE_TYPE_CLASS, "invisible fixed top-0 left-0 w-max");
  line.style.fontSize = `${note.size ?? TITLE_FONT_SIZE}px`;
  line.textContent = titleLine(note.text) || NO_WORDS;
  document.body.append(line);
  const width = line.offsetWidth;
  line.remove();
  setTitleLineWidth(note, width);
  return width;
}

/** Where a Text's words are drawn in its box, which can be far wider. */
export function titleWords(
  note: CanvasNote,
  boxWidth: number,
  measuredWidth: number | undefined,
): CanvasBox {
  const lineWidth = measuredWidth ?? titleLineWidth(note);
  const room = boxWidth - 2 * TITLE_PADDING;
  return {
    x: TITLE_PADDING,
    y: TITLE_PADDING,
    width: Math.min(lineWidth, room),
    height:
      fittedTitleSize(note.size ?? TITLE_FONT_SIZE, lineWidth, room) *
      TITLE_LINE_HEIGHT,
  };
}
