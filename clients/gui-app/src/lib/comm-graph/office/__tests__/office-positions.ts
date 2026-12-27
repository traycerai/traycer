/**
 * Six positions of one small task, three windows to look at them through, and
 * trips from one to another.
 */
import {
  HQ,
  here,
  inputAt,
  solos,
  teamOf,
  type Position,
} from "@/lib/comm-graph/office/__tests__/office-scene-fixtures";
import type {
  OfficeSceneInput,
  OfficeSize,
} from "@/lib/comm-graph/office/office-types";

export const USUAL: OfficeSize = { width: 1400, height: 820 };
// Of the sweeps' sizes, `LOW` differs from `USUAL` in its height alone and from
// `NARROW` in its width alone, and each of those changes how many desks stand
// empty.
const LOW: OfficeSize = { width: 1400, height: 350 };
const NARROW: OfficeSize = { width: 500, height: 350 };
export const SIZES: ReadonlyArray<OfficeSize> = [USUAL, LOW, NARROW];

const THREE = teamOf("a", 3, 20);
const FOUR = teamOf("b", 4, 30);
const SIX = teamOf("d", 6, 40);
const LARGE = teamOf("big", 20, 60);
const LONERS = solos("s", 9, 100);

/** In the order they are reached; the last one is live. */
export const POSITIONS: ReadonlyArray<Position> = [
  {
    agents: [HQ, ...THREE, ...FOUR, ...LONERS.slice(0, 8)],
    ahead: LONERS.slice(8),
    quiet: [],
  },
  here(HQ, ...LONERS.slice(0, 3), ...SIX),
  here(HQ, ...LARGE, ...LONERS.slice(0, 2)),
  here(HQ, ...THREE, ...FOUR, ...LONERS),
  {
    agents: [HQ, ...THREE, ...FOUR, ...LONERS.slice(0, 3)],
    ahead: [],
    quiet: FOUR,
  },
  {
    agents: [HQ, ...THREE, ...SIX.slice(0, 4), ...LONERS.slice(0, 6)],
    ahead: SIX.slice(4),
    quiet: [],
  },
];
export const INDEXES = POSITIONS.map((_position, index) => index);

export function inputFor(at: number, size: OfficeSize): OfficeSceneInput {
  const isLive = at === POSITIONS.length - 1;
  return {
    ...inputAt(POSITIONS[at], isLive ? null : (at + 1) * 1000),
    viewport: size,
  };
}

export function sizeName({ width, height }: OfficeSize): string {
  return `${width}x${height}`;
}

/** A small generator of the same numbers every run. */
export function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** One size for each step: the window is resized once on the way. */
export function tripSizes(
  length: number,
  below: (count: number) => number,
): ReadonlyArray<OfficeSize> {
  const from = SIZES[below(SIZES.length)];
  const to = SIZES[below(SIZES.length)];
  const at = 1 + below(length - 1);
  return Array.from({ length }, (_unused, step) => (step < at ? from : to));
}
