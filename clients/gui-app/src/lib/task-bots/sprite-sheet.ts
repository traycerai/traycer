import type { ChatAppearanceSprite } from "@traycer/protocol/host/epic/chat-appearance";

/** The background that shows one cell of a sheet filling its box. */
export interface SpriteCellCrop {
  readonly backgroundSize: string;
  readonly backgroundPosition: string;
}

function axisPosition(index: number, count: number): string {
  return count === 1 ? "0%" : `${String((index / (count - 1)) * 100)}%`;
}

/**
 * How cell `cell` (from 0, in reading order) of a `columns` by `rows` sheet
 * is shown, or `null` when the sheet has no such cell.
 */
export function spriteCellCrop(
  columns: number,
  rows: number,
  cell: number,
): SpriteCellCrop | null {
  if (!Number.isInteger(cell) || cell < 0 || cell >= columns * rows) {
    return null;
  }
  return {
    backgroundSize: `${String(columns * 100)}% ${String(rows * 100)}%`,
    backgroundPosition: `${axisPosition(cell % columns, columns)} ${axisPosition(
      Math.floor(cell / columns),
      rows,
    )}`,
  };
}

/** Whether two saved looks name the same icon, or both none. */
export function spritesEqual(
  a: ChatAppearanceSprite | null | undefined,
  b: ChatAppearanceSprite | null | undefined,
): boolean {
  const one = a ?? null;
  const other = b ?? null;
  if (one === null || other === null) return one === other;
  return one.sheet === other.sheet && one.cell === other.cell;
}
