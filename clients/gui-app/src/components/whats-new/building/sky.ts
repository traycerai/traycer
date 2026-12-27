import { fill, repeatableRandom, surfaceOf, type Surface } from "./pixels";
import { pickFrom } from "./rooms";
import { SKY_HEIGHT } from "./shell";

const DIGITS: Readonly<Record<string, readonly string[]>> = {
  "2": [".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"],
  "0": [".###.", "#...#", "#..##", "#.#.#", "##..#", "#...#", ".###."],
  H: ["#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  I: ["###", ".#.", ".#.", ".#.", ".#.", ".#.", "###"],
  "!": ["#", "#", "#", "#", "#", ".", "#"],
};

function signCells(
  letters: ReadonlyArray<readonly [letter: string, x: number]>,
): ReadonlyArray<readonly [number, number]> {
  return letters.flatMap(([letter, left]) =>
    DIGITS[letter].flatMap((row, y) =>
      Array.from(row).flatMap((cell, x): ReadonlyArray<[number, number]> =>
        cell === "#" ? [[left + x * 9, SKY_HEIGHT - 92 + y * 9]] : [],
      ),
    ),
  );
}

/** The lamps of the sign on the roof. */
export const SIGNS = {
  "from-v1": [
    ...signCells([
      ["2", 118],
      ["0", 196],
    ]),
    [175, SKY_HEIGHT - 38] as const,
  ],
  new: signCells([
    ["H", 131],
    ["I", 185],
    ["!", 221],
  ]),
};

/** Two rows of far buildings, the nearer one first. */
export function drawSkylines(random: () => number): readonly Surface[] {
  return [
    { wall: "#0a181c", low: 110, spread: 120 },
    { wall: "#0c1f24", low: 60, spread: 90 },
  ].map(({ wall, low, spread }) => {
    const g = surfaceOf(1500, 260);
    let x = 0;
    while (x < 1500) {
      const width = 26 + Math.floor(random() * 44);
      const height = low + Math.floor(random() * spread);
      const top = 260 - height;
      fill(g, [x, top, width, height], wall);
      if (random() < 0.3) fill(g, [x + width / 2, top - 14, 1, 14], wall);
      for (let y = top + 6; y < 254; y += 8) {
        for (let at = x + 4; at < x + width - 4; at += 7) {
          if (random() >= 0.13) continue;
          const light = pickFrom(random, [
            "#5d5434",
            "#2a4f57",
            "#6b5a35",
            "#23434a",
          ]);
          fill(g, [at, y, 3, 4], light);
        }
      }
      x += width;
    }
    return g;
  });
}

export interface Star {
  readonly x: number;
  readonly y: number;
  readonly phase: number;
}

export function scatterStars(random: () => number): readonly Star[] {
  return Array.from({ length: 90 }, () => ({
    x: random(),
    y: random() * 0.62,
    phase: random(),
  }));
}

const CONFETTI = [
  "#6aa7f5",
  "#e3ad55",
  "#a78bf0",
  "#63c58e",
  "#ee7fb6",
  "#4fc3c8",
  "#f08a7a",
];

/** Confetti from the sign, `since` seconds after it burst. */
export function drawConfetti(
  g: Surface,
  since: number,
  place: {
    readonly toX: (x: number) => number;
    readonly toY: (y: number) => number;
    readonly scale: number;
  },
): void {
  if (since < 0 || since >= 5) return;
  const random = repeatableRandom(99);
  for (let i = 0; i < 130; i++) {
    const angle = random() * Math.PI * 2;
    const speed = 60 + random() * 150;
    const color = pickFrom(random, CONFETTI);
    const age = Math.max(0, since - random() * 0.6);
    const flown = speed * (1 - Math.exp(-1.6 * age));
    g.globalAlpha = Math.min(1, Math.max(0, 1.6 - age * 0.4));
    g.fillStyle = color;
    const size = Math.max(3, 4 * place.scale);
    g.fillRect(
      place.toX(180 + Math.cos(angle) * flown),
      place.toY(SKY_HEIGHT - 60 + Math.sin(angle) * flown + 26 * age * age),
      size,
      size,
    );
  }
  g.globalAlpha = 1;
}
