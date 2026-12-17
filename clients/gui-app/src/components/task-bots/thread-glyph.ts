import { createLucideIcon, type LucideIcon } from "lucide-react";

/**
 * The glyph a thread wears wherever it is named: lucide's `Spool` turned 35°
 * so its axis runs from lower left to upper right, and scaled to 0.86 so the
 * turned outline stays inside the 24 grid. Upright, the spool reads as an
 * hourglass at 12 px; turned, it reads as a spool of thread. Drawn on lucide's
 * own props, so the stroke width, caps and joins match every other icon.
 */
export const ThreadGlyph: LucideIcon = createLucideIcon("thread-spool", [
  [
    "path",
    {
      d: "M14.812 15.481L4.169 11.852A1.72 1.72 35 0 0 2.617 14.878L12.492 21.793A1.72 1.72 35 0 0 14.819 19.306L14.191 18.531A1.72 1.72 35 0 1 14.123 16.465L17.663 11.409",
      key: "thread-spool-lower",
    },
  ],
  [
    "path",
    {
      d: "M9.188 8.519L19.831 12.148A1.72 1.72 35 0 0 21.383 9.122L11.508 2.207A1.72 1.72 35 0 0 9.181 4.694L9.809 5.469A1.72 1.72 35 0 1 9.877 7.535L6.336 12.592",
      key: "thread-spool-upper",
    },
  ],
]);
