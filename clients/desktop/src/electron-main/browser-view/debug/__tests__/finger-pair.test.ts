import { describe, expect, it } from "vitest";
import type { DesktopTouchPoint } from "../desktop-touch-frames";
import { FingerPair } from "../finger-pair";

type Verdict = "scroll" | "pinch" | "late pinch";

interface FingerPairCase {
  readonly name: string;
  readonly start: readonly DesktopTouchPoint[];
  readonly shown: number;
  readonly steps: ReadonlyArray<readonly DesktopTouchPoint[]>;
  readonly expected: readonly Verdict[];
}

function pairAt(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): readonly DesktopTouchPoint[] {
  return [
    { id: 1, x: x1, y: y1 },
    { id: 2, x: x2, y: y2 },
  ];
}

function repeatVerdict(count: number, verdict: Verdict): readonly Verdict[] {
  return Array.from({ length: count }, () => verdict);
}

const SIDE_BY_SIDE = pairAt(100, 400, 180, 400);
const WIDE_START = pairAt(100, 400, 220, 400);

const DRIFTING_UP_STEPS: ReadonlyArray<readonly DesktopTouchPoint[]> =
  Array.from({ length: 10 }, (_, index) => {
    const step = index + 1;
    const y = 400 - 25 * step;
    return pairAt(100 - 1.5 * step, y, 220 + 1.5 * step, y);
  });

const WIDE_DRIFTING_UP_STEPS: ReadonlyArray<readonly DesktopTouchPoint[]> =
  Array.from({ length: 10 }, (_, index) => {
    const step = index + 1;
    const y = 400 - 25 * step;
    return pairAt(100 - 3 * step, y, 220 + 3 * step, y);
  });

const CASES: readonly FingerPairCase[] = [
  {
    name: "both 250 px up in ten steps stays scroll throughout",
    start: SIDE_BY_SIDE,
    shown: 1,
    steps: Array.from({ length: 10 }, (_, index) => {
      const y = 400 - 25 * (index + 1);
      return pairAt(100, y, 180, y);
    }),
    expected: repeatVerdict(10, "scroll"),
  },
  {
    name: "one finger 4 px ahead, then both up stays scroll throughout",
    start: pairAt(100, 320, 100, 400),
    shown: 1,
    steps: [
      pairAt(100, 316, 100, 400),
      ...Array.from({ length: 5 }, (_, index) => {
        const travel = 25 * (index + 1);
        return pairAt(100, 316 - travel, 100, 400 - travel);
      }),
    ],
    expected: repeatVerdict(6, "scroll"),
  },
  {
    name: "both rest and tremble by less than 1 px stays scroll",
    start: SIDE_BY_SIDE,
    shown: 1,
    steps: [pairAt(99.4, 400, 180.6, 400), pairAt(100.5, 400.4, 179.5, 399.6)],
    expected: ["scroll", "scroll"],
  },
  {
    name: "both rest and tremble by 1.5 px stays scroll",
    start: SIDE_BY_SIDE,
    shown: 1,
    steps: [pairAt(98.5, 400, 181.5, 400), pairAt(101.5, 400, 178.5, 400)],
    expected: ["scroll", "scroll"],
  },
  {
    name: "one finger 1 px back while the other goes 20 px up, then both up stays scroll throughout",
    start: SIDE_BY_SIDE,
    shown: 1,
    steps: [
      pairAt(100, 401, 180, 380),
      ...Array.from({ length: 4 }, (_, index) => {
        const travel = 25 * (index + 1);
        return pairAt(100, 401 - travel, 180, 380 - travel);
      }),
    ],
    expected: repeatVerdict(5, "scroll"),
  },
  {
    name: "both 2 px away from each other pinches at the first step",
    start: SIDE_BY_SIDE,
    shown: 1,
    steps: [pairAt(98, 400, 182, 400)],
    expected: ["pinch"],
  },
  {
    name: "one finger rests while the other goes up to 8 px away stays scroll",
    start: SIDE_BY_SIDE,
    shown: 1,
    steps: [pairAt(100, 400, 184, 400), pairAt(100, 400, 188, 400)],
    expected: ["scroll", "scroll"],
  },
  {
    name: "one finger rests while the other goes more than 8 px away pinches",
    start: SIDE_BY_SIDE,
    shown: 1,
    steps: [pairAt(100, 400, 189, 400)],
    expected: ["pinch"],
  },
  {
    name: "one finger rests while the other steps 4 px, 8 px, then 9 px away still reports pinch rather than late pinch",
    start: SIDE_BY_SIDE,
    shown: 1,
    steps: [
      pairAt(100, 400, 184, 400),
      pairAt(100, 400, 188, 400),
      pairAt(100, 400, 189, 400),
    ],
    expected: ["scroll", "scroll", "pinch"],
  },
  {
    name: "both 4 px up within touch slop then apart still reports pinch rather than late pinch",
    start: SIDE_BY_SIDE,
    shown: 1,
    steps: [pairAt(100, 396, 180, 396), pairAt(95, 396, 185, 396)],
    expected: ["scroll", "pinch"],
  },
  {
    name: "both 200 px up, then apart reports late pinch within the first 10 px of change",
    start: SIDE_BY_SIDE,
    shown: 1,
    steps: [
      ...Array.from({ length: 8 }, (_, index) => {
        const y = 400 - 25 * (index + 1);
        return pairAt(100, y, 180, y);
      }),
      pairAt(96, 200, 184, 200),
    ],
    expected: [...repeatVerdict(8, "scroll"), "late pinch"],
  },
  {
    name: "both 250 px up while drifting apart at shown 0.8 reports late pinch once window span reaches 120 and window change reaches 24",
    start: WIDE_START,
    shown: 0.8,
    steps: DRIFTING_UP_STEPS,
    expected: [...repeatVerdict(9, "scroll"), "late pinch"],
  },
  {
    name: "both 250 px up while drifting apart the same way at shown 0.3 stays scroll at that step",
    start: WIDE_START,
    shown: 0.3,
    steps: DRIFTING_UP_STEPS,
    expected: repeatVerdict(10, "scroll"),
  },
  {
    name: "both 250 px up with 60 px drift at shown 0.3 reports late pinch once drift reaches 48 px",
    start: WIDE_START,
    shown: 0.3,
    steps: WIDE_DRIFTING_UP_STEPS,
    expected: [
      ...repeatVerdict(7, "scroll"),
      ...repeatVerdict(3, "late pinch"),
    ],
  },
];

describe("FingerPair", () => {
  it.each(CASES)("$name", ({ start, shown, steps, expected }) => {
    const pair = new FingerPair(start);
    expect(steps.map((points) => pair.follow(points, shown))).toEqual(expected);
  });
});
