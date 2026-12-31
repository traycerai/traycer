import { createLucideIcon, type LucideIcon } from "lucide-react";

/** A glyph's cells, row 0 on top: `#` drawn, `o` an eye left open. */
export type GlyphRows = readonly string[];

/** The mascot's body on its own ten-cell grid, for every larger size. */
export const TRACY_ROWS: GlyphRows = [
  "...####...",
  ".########.",
  "##########",
  "##o####o##",
  "##o####o##",
  "##########",
  "##########",
  ".########.",
];

/** The drawn cells as one path, centred in the box. */
export function glyphPath(box: number, rows: GlyphRows, cell: number): string {
  const left = (box - rows[0].length * cell) / 2;
  const top = (box - rows.length * cell) / 2;
  const c = String(cell);
  return rows
    .flatMap((row, y) =>
      [...row].flatMap((mark, x) =>
        mark === "#"
          ? [
              `M${String(left + x * cell)} ${String(top + y * cell)}h${c}v${c}h-${c}z`,
            ]
          : [],
      ),
    )
    .join("");
}

/** Tracy's one-colour mark for a list that draws its icons from `LucideIcon`s. */
export const TracyIcon: LucideIcon = createLucideIcon("tracy", [
  [
    "path",
    {
      d: glyphPath(24, TRACY_ROWS, 2),
      fill: "currentColor",
      stroke: "none",
      key: "body",
    },
  ],
]);
