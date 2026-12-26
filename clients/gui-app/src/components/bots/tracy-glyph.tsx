import type { ReactElement } from "react";
import { cn } from "@/lib/utils";
import { glyphPath, TRACY_ROWS, type GlyphRows } from "./tracy-icon";

export type TracyGlyphSize = "xs" | "sm" | "default" | "lg";

/** The mascot's body at the smallest size, where a cell is two pixels. */
const SMALL_ROWS: GlyphRows = [
  ".#####.",
  "#######",
  "##o#o##",
  "##o#o##",
  "#######",
  ".#####.",
];

/** Each size's box in pixels, its rows, and the whole pixels of one cell. */
const GLYPH: Readonly<
  Record<
    TracyGlyphSize,
    {
      readonly box: number;
      readonly rows: GlyphRows;
      readonly cell: number;
      readonly className: string;
    }
  >
> = {
  xs: { box: 16, rows: SMALL_ROWS, cell: 2, className: "size-4" },
  sm: { box: 24, rows: TRACY_ROWS, cell: 2, className: "size-6" },
  default: { box: 32, rows: TRACY_ROWS, cell: 3, className: "size-8" },
  lg: { box: 40, rows: TRACY_ROWS, cell: 4, className: "size-10" },
};

/**
 * Tracy's mark in one colour, the text colour of where it sits, with the eyes
 * left open: it has no fill behind it, so it follows the theme and the row's
 * own tone.
 */
export function TracyGlyph(props: {
  readonly size: TracyGlyphSize;
  readonly className: string | undefined;
}): ReactElement {
  const { box, rows, cell, className } = GLYPH[props.size];
  return (
    <svg
      viewBox={`0 0 ${String(box)} ${String(box)}`}
      aria-hidden="true"
      focusable="false"
      shapeRendering="crispEdges"
      fill="currentColor"
      data-testid="tracy-glyph"
      className={cn("shrink-0", className, props.className)}
    >
      <path d={glyphPath(box, rows, cell)} />
    </svg>
  );
}
