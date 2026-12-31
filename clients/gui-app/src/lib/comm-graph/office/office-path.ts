/**
 * Four-way BFS finds shortest paths on uniform tiles without a heuristic.
 * Allow a blocked goal so agents can reach their own chairs while routes
 * past them still avoid the chairs. Everyone can share one floor plan.
 */
import type {
  OfficeLayout,
  OfficeTilePos,
} from "@/lib/comm-graph/office/office-types";

/** Deterministic expansion order, so two runs return the identical route. */
const NEIGHBOUR_OFFSETS: ReadonlyArray<OfficeTilePos> = [
  { col: 0, row: -1 },
  { col: 0, row: 1 },
  { col: -1, row: 0 },
  { col: 1, row: 0 },
];

/**
 * A thousand-agent sync can run dozens of searches of 103,896 cells each.
 * Reuse both grids across synchronous, non-reentrant searches. Each clears
 * the active range of `seen` and reads only its own links in `cameFrom`.
 */
let scratchCameFrom = new Int32Array(0);
let scratchSeen = new Uint8Array(0);
let scratchGrowths = 0;

/** What the scratch holds and how often it has had to grow. For the budgets. */
export interface OfficePathScratchStats {
  readonly capacity: number;
  readonly growths: number;
}

export function officePathScratch(): OfficePathScratchStats {
  return { capacity: scratchCameFrom.length, growths: scratchGrowths };
}

/** Grow exactly to fit because the grid size changes only with the plan. */
function takeScratch(cellCount: number): void {
  if (scratchCameFrom.length < cellCount) {
    scratchCameFrom = new Int32Array(cellCount);
    scratchSeen = new Uint8Array(cellCount);
    scratchGrowths += 1;
    return;
  }
  scratchSeen.fill(0, 0, cellCount);
}

function inBounds(layout: OfficeLayout, tile: OfficeTilePos): boolean {
  return (
    Number.isInteger(tile.col) &&
    Number.isInteger(tile.row) &&
    tile.col >= 0 &&
    tile.row >= 0 &&
    tile.col < layout.cols &&
    tile.row < layout.rows
  );
}

/**
 * The tiles to step through, `from` EXCLUSIVE and `to` INCLUSIVE, or `null`
 * when no route exists. An empty array means the walker is already there.
 *
 * `from` is not required to be walkable: a character standing on its own chair
 * is the normal case for leaving one.
 */
export function findOfficePath(
  layout: OfficeLayout,
  from: OfficeTilePos,
  to: OfficeTilePos,
): ReadonlyArray<OfficeTilePos> | null {
  if (!inBounds(layout, from) || !inBounds(layout, to)) return null;
  if (from.col === to.col && from.row === to.row) return [];

  const cellCount = layout.cols * layout.rows;
  const startIndex = from.row * layout.cols + from.col;
  const goalIndex = to.row * layout.cols + to.col;
  takeScratch(cellCount);
  const cameFrom = scratchCameFrom;
  const seen = scratchSeen;
  seen[startIndex] = 1;

  const queue: number[] = [startIndex];
  let head = 0;
  while (head < queue.length) {
    const current = queue[head];
    head += 1;
    const col = current % layout.cols;
    const row = (current - col) / layout.cols;
    for (const offset of NEIGHBOUR_OFFSETS) {
      const nextCol = col + offset.col;
      const nextRow = row + offset.row;
      if (nextCol < 0 || nextRow < 0) continue;
      if (nextCol >= layout.cols || nextRow >= layout.rows) continue;
      const next = nextRow * layout.cols + nextCol;
      if (seen[next] === 1) continue;
      if (next !== goalIndex && !layout.walkable[nextRow][nextCol]) continue;
      seen[next] = 1;
      cameFrom[next] = current;
      if (next === goalIndex) {
        return reconstruct(layout, cameFrom, startIndex, goalIndex);
      }
      queue.push(next);
    }
  }
  return null;
}

function reconstruct(
  layout: OfficeLayout,
  cameFrom: Int32Array,
  startIndex: number,
  goalIndex: number,
): ReadonlyArray<OfficeTilePos> {
  const reversed: OfficeTilePos[] = [];
  let cursor = goalIndex;
  while (cursor !== startIndex && cursor !== -1) {
    const col = cursor % layout.cols;
    reversed.push({ col, row: (cursor - col) / layout.cols });
    cursor = cameFrom[cursor];
  }
  reversed.reverse();
  return reversed;
}
