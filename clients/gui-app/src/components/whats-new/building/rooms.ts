import { fill, surfaceOf, type Surface } from "./pixels";

export const FLOOR_COUNT = 6;
export const ROOM_WIDTH = 280;
export const ROOM_HEIGHT = 104;

const SHELF_COLORS = [
  "#6aa7f5",
  "#e3ad55",
  "#a78bf0",
  "#63c58e",
  "#ee7fb6",
  "#4fc3c8",
];

export function pickFrom(
  random: () => number,
  options: readonly string[],
): string {
  return options[Math.floor(random() * options.length)];
}

/** The top left corner of service `index`'s socket on the switchboard. */
export function socketAt(index: number): readonly [number, number] {
  return [106 + (index % 4) * 39, 16 + Math.floor(index / 4) * 28];
}

/** A papered wall over a floor, in four colours. */
export function wall(
  g: Surface,
  [base, dot, dado, floor]: readonly [
    base: string,
    dot: string,
    dado: string,
    floor: string,
  ],
): void {
  fill(g, [0, 0, ROOM_WIDTH, 104], base);
  for (let y = 6; y < 74; y += 8)
    for (let x = (y / 8) % 2 ? 4 : 8; x < ROOM_WIDTH; x += 8)
      fill(g, [x, y, 1, 1], dot);
  fill(g, [0, 76, ROOM_WIDTH, 24], dado);
  fill(g, [0, 75, ROOM_WIDTH, 1], dot);
  for (let x = 0; x < ROOM_WIDTH; x += 20) fill(g, [x, 78, 1, 20], dot);
  fill(g, [0, 98, ROOM_WIDTH, 6], floor);
  fill(g, [0, 98, ROOM_WIDTH, 1], dot);
  fill(g, [0, 0, ROOM_WIDTH, 3], "#0003");
}
function drawBricks(g: Surface, height: number): void {
  fill(g, [0, 0, ROOM_WIDTH, height], "#5b3429");
  for (let y = 0; y < height; y += 6) {
    fill(g, [0, y, ROOM_WIDTH, 1], "#472720");
    for (let x = (y / 6) % 2 ? 0 : 7; x < ROOM_WIDTH; x += 14)
      fill(g, [x, y, 1, 6], "#472720");
  }
}

export const lampAt = (g: Surface, x: number, c: string): void => {
  fill(g, [x, 0, 1, 9], "#0b1214");
  fill(g, [x - 3, 9, 7, 2], c);
  fill(g, [x - 5, 11, 11, 3], c);
  fill(g, [x - 3, 14, 7, 1], "#ffe9b8");
};
const DRAW_ROOMS: ReadonlyArray<(g: Surface, random: () => number) => void> = [
  function studio(g: Surface): void {
    wall(g, ["#4a2f58", "#5d3f6d", "#3a2446", "#8a5a48"]);
    fill(g, [122, 26, 56, 62], "#c98f4a");
    fill(g, [124, 28, 52, 58], "#e8b865");
    fill(g, [128, 32, 44, 54], "#27384a");
    fill(g, [130, 34, 40, 52], "#33506a");
    for (let i = 0; i < 26; i++) {
      fill(g, [134 + i, 78 - i * 1.4, 3, 2], "#3f6180");
    }
    fill(g, [34, 44, 66, 3], "#9b6a45");
    fill(g, [34, 47, 66, 1], "#6b4630");
    fill(g, [34, 68, 66, 3], "#9b6a45");
    fill(g, [34, 71, 66, 1], "#6b4630");
    SHELF_COLORS.forEach((c, i) => {
      fill(g, [37 + i * 10, 59, 7, 9], "#cfe3e6");
      fill(g, [38 + i * 10, 61, 5, 7], c);
      fill(g, [38 + i * 10, 57, 5, 2], "#7d5236");
    });
    fill(g, [40, 40, 9, 2], "#e3ad55");
    fill(g, [42, 36, 5, 4], "#e3ad55");
    fill(g, [56, 41, 8, 2], "#ffcf4a");
    fill(g, [70, 38, 3, 5], "#f0647f");
    fill(g, [76, 38, 3, 5], "#f0647f");
    fill(g, [73, 40, 3, 2], "#b63c57");
    fill(g, [88, 34, 1, 10], "#55606a");
    fill(g, [87, 32, 3, 3], "#f25a4a");
    for (const [x0, dir] of [
      [0, 1],
      [256, -1],
    ])
      for (let i = 0; i < 24; i++) {
        const x = dir > 0 ? x0 + i : x0 + 23 - i;
        const c = ["#8e3348", "#a83f54", "#c4526a", "#a83f54"][i % 4];
        fill(g, [x, 0, 1, 100 - (i > 18 ? (i - 18) * 7 : 0)], c);
      }
    for (let x = 0; x < ROOM_WIDTH; x++)
      fill(
        g,
        [x, 3, 1, 9 + Math.round(4 * Math.abs(Math.sin(x / 14)))],
        ["#8e3348", "#a83f54", "#c4526a", "#a83f54"][x % 4],
      );
    fill(g, [0, 0, ROOM_WIDTH, 3], "#e8b865");
    fill(g, [120, 94, 60, 5], "#d99a4e");
    fill(g, [120, 94, 60, 1], "#ffd98a");
    fill(g, [114, 99, 72, 5], "#b87a3c");
    fill(g, [114, 99, 72, 1], "#e8b865");
    fill(g, [196, 92, 76, 4], "#9b6a45");
    fill(g, [196, 92, 76, 1], "#c98f62");
    fill(g, [200, 96, 4, 8], "#6b4630");
    fill(g, [264, 96, 4, 8], "#6b4630");
  },
  function switchboard(g: Surface): void {
    wall(g, ["#12404a", "#1d5661", "#0e323b", "#7a563c"]);
    fill(g, [98, 8, 168, 66], "#573726");
    fill(g, [100, 10, 164, 62], "#7d5236");
    fill(g, [102, 12, 160, 58], "#4a2f22");
    fill(g, [100, 10, 164, 1], "#b07a52");
    for (let i = 0; i < 8; i++) {
      const [x, y] = socketAt(i);
      fill(g, [x - 1, y - 1, 32, 20], "#2a1a13");
      fill(g, [x, y, 30, 18], "#16262b");
      fill(g, [x, y, 30, 1], "#2c464d");
      fill(g, [x + 13, y + 20, 4, 4], "#1a0f0a");
    }
    fill(g, [30, 82, 62, 4], "#a06c48");
    fill(g, [30, 82, 62, 1], "#cf9468");
    fill(g, [34, 86, 4, 18], "#6b4630");
    fill(g, [84, 86, 4, 18], "#6b4630");
    fill(g, [66, 70, 20, 12], "#2b3b42");
    fill(g, [68, 72, 16, 7], "#0d1a1e");
    fill(g, [72, 80, 8, 2], "#93a6ad");
    fill(g, [40, 22, 18, 18], "#e9e2cf");
    fill(g, [38, 24, 22, 14], "#e9e2cf");
    fill(g, [40, 24, 18, 14], "#fffdf2");
    fill(g, [48, 26, 1, 6], "#24363c");
    fill(g, [48, 31, 5, 1], "#24363c");
    fill(g, [8, 78, 12, 20], "#c4693f");
    fill(g, [6, 76, 16, 3], "#db8455");
    fill(g, [8, 54, 3, 22], "#3f9a63");
    fill(g, [14, 48, 3, 28], "#4fb377");
    fill(g, [4, 58, 5, 4], "#4fb377");
    fill(g, [17, 54, 5, 4], "#63c58e");
  },
  function factory(g: Surface, random: () => number): void {
    drawBricks(g, 104);
    for (let i = 0; i < 46; i++)
      fill(
        g,
        [
          Math.floor(random() * 20) * 14 + 1,
          Math.floor(random() * 16) * 6 + 1,
          12,
          5,
        ],
        "#6a3f31",
      );
    for (const x of [28, 206]) {
      fill(g, [x - 2, 20, 44, 38], "#2d1b17");
      fill(g, [x, 22, 40, 34], "#1c4652");
      fill(g, [x, 22, 40, 12], "#2a6070");
      fill(g, [x + 19, 22, 2, 34], "#2d1b17");
      fill(g, [x, 38, 40, 2], "#2d1b17");
    }
    fill(g, [0, 8, ROOM_WIDTH, 5], "#7b8b92");
    fill(g, [0, 8, ROOM_WIDTH, 1], "#b4c3c9");
    fill(g, [0, 12, ROOM_WIDTH, 1], "#4c5a60");
    for (const x of [14, 96, 190, 262]) {
      fill(g, [x, 6, 6, 9], "#93a4ab");
      fill(g, [x, 6, 6, 1], "#cfdbe0");
    }
    fill(g, [140, 13, 6, 20], "#7b8b92");
    fill(g, [140, 13, 1, 20], "#b4c3c9");
    fill(g, [0, 98, ROOM_WIDTH, 6], "#59636a");
    for (let x = 0; x < ROOM_WIDTH; x += 12) {
      fill(g, [x, 98, 6, 2], "#e8b23f");
      fill(g, [x + 6, 98, 6, 2], "#22282b");
    }
    fill(g, [14, 78, 262, 8], "#2b3338");
    fill(g, [14, 78, 262, 1], "#5d6b73");
    for (let x = 24; x < 276; x += 34) fill(g, [x, 86, 4, 12], "#3c474d");
  },
  function library(g: Surface, random: () => number): void {
    wall(g, ["#1f4437", "#2b5848", "#18362c", "#8a5f3e"]);
    fill(g, [94, 8, 180, 84], "#5a3a26");
    fill(g, [94, 8, 180, 2], "#a87449");
    for (let s = 0; s < 4; s++) {
      const y = 12 + s * 20;
      fill(g, [97, y, 174, 17], "#2b1a11");
      let x = 99;
      while (x < 266) {
        const bw = 2 + Math.floor(random() * 4),
          bh = 10 + Math.floor(random() * 6);
        if (random() < 0.12) {
          x += 6;
          continue;
        }
        const c = pickFrom(random, [
          "#c4526a",
          "#e3ad55",
          "#4fc3c8",
          "#6aa7f5",
          "#a78bf0",
          "#63c58e",
          "#e9dfc6",
          "#b86b3f",
        ]);
        fill(g, [x, y + 17 - bh, bw, bh], c);
        fill(g, [x, y + 17 - bh + 2, bw, 1], "#0004");
        x += bw + 1;
      }
      fill(g, [95, y + 17, 178, 3], "#7d5236");
      fill(g, [95, y + 17, 178, 1], "#a87449");
    }
    for (let i = 0; i < 18; i++) {
      fill(g, [214 + i * 0.4, 92 - i * 5, 2, 5], "#d9a066");
      fill(g, [226 + i * 0.4, 92 - i * 5, 2, 5], "#d9a066");
      if (i % 2) fill(g, [215 + i * 0.4, 92 - i * 5, 13, 2], "#f0bd82");
    }
    fill(g, [30, 18, 30, 30], "#7d5236");
    fill(g, [32, 20, 26, 26], "#1c4652");
    fill(g, [44, 20, 2, 26], "#7d5236");
    fill(g, [32, 32, 26, 2], "#7d5236");
    fill(g, [50, 23, 4, 4], "#e9f7f8");
    fill(g, [18, 82, 66, 4], "#a06c48");
    fill(g, [18, 82, 66, 1], "#d9a066");
    fill(g, [22, 86, 4, 18], "#6b4630");
    fill(g, [76, 86, 4, 18], "#6b4630");
    fill(g, [25, 72, 2, 10], "#d9b45a");
    fill(g, [19, 68, 15, 5], "#2f8f62");
    fill(g, [19, 68, 15, 1], "#5cc48f");
    fill(g, [40, 100, 220, 3], "#8e3348");
    fill(g, [44, 101, 212, 1], "#e8b865");
  },
  function environment(g: Surface): void {
    fill(g, [0, 98, ROOM_WIDTH, 6], "#6f4c3a");
    fill(g, [0, 98, ROOM_WIDTH, 1], "#936851");
    for (const [x, a] of [
      [96, 44],
      [160, 44],
      [222, 46],
    ]) {
      fill(g, [x, 80, a, 4], "#a06c48");
      fill(g, [x, 80, a, 1], "#d9a066");
      fill(g, [x + 3, 84, 3, 20], "#6b4630");
      fill(g, [x + a - 6, 84, 3, 20], "#6b4630");
    }
    fill(g, [104, 62, 28, 16], "#8b9aa3");
    fill(g, [106, 64, 24, 12], "#0d1a1e");
    fill(g, [100, 78, 36, 2], "#b9c6cc");
    fill(g, [164, 56, 26, 18], "#39464d");
    fill(g, [166, 58, 22, 13], "#0d1a1e");
    fill(g, [174, 74, 6, 4], "#39464d");
    fill(g, [170, 78, 14, 2], "#39464d");
    fill(g, [193, 54, 9, 26], "#4d5c64");
    fill(g, [195, 57, 5, 1], "#9eebf2");
    fill(g, [195, 60, 5, 1], "#2b363b");
    fill(g, [228, 74, 34, 6], "#5d6b73");
    fill(g, [228, 74, 34, 1], "#9fb0b7");
    fill(g, [230, 52, 30, 22], "#1a2f36");
    fill(g, [232, 50, 26, 2], "#7fa9b3");
    fill(g, [230, 52, 1, 22], "#7fa9b3");
    fill(g, [259, 52, 1, 22], "#7fa9b3");
    fill(g, [92, 38, 176, 3], "#a06c48");
    fill(g, [92, 38, 176, 1], "#d9a066");
    fill(g, [20, 58, 16, 40], "#7d5236");
    fill(g, [22, 60, 12, 16], "#5a3a26");
    fill(g, [22, 78, 12, 18], "#5a3a26");
    fill(g, [31, 76, 2, 2], "#ffd98a");
  },
  function roof(g: Surface): void {
    fill(g, [0, 98, ROOM_WIDTH, 6], "#4a5a60");
    fill(g, [0, 98, ROOM_WIDTH, 1], "#7f949c");
    for (let x = 6; x < ROOM_WIDTH; x += 14) fill(g, [x, 100, 1, 4], "#3a474d");
    fill(g, [0, 82, ROOM_WIDTH, 2], "#6d8088");
    for (let x = 4; x < ROOM_WIDTH; x += 10) fill(g, [x, 84, 1, 14], "#55666d");
    fill(g, [24, 86, 58, 3], "#a06c48");
    fill(g, [24, 86, 58, 1], "#d9a066");
    fill(g, [28, 89, 3, 9], "#6b4630");
    fill(g, [74, 89, 3, 9], "#6b4630");
    fill(g, [6, 28, 2, 70], "#2b363b");
    fill(g, [272, 28, 2, 70], "#2b363b");
  },
];

/** A piece of bare wall, which repeats upwards. */
export const WALL_HEIGHT = 48;

/** The wall of each room without what stands in it; none on the roof. */
export function drawWalls(): readonly (Surface | null)[] {
  const papered = (base: string, dot: string): Surface => {
    const g = surfaceOf(ROOM_WIDTH, WALL_HEIGHT);
    fill(g, [0, 0, ROOM_WIDTH, WALL_HEIGHT], base);
    for (let y = 1; y < WALL_HEIGHT; y += 8)
      for (let x = y % 16 === 1 ? 4 : 8; x < ROOM_WIDTH; x += 8)
        fill(g, [x, y, 1, 1], dot);
    return g;
  };
  const bricks = surfaceOf(ROOM_WIDTH, WALL_HEIGHT);
  drawBricks(bricks, WALL_HEIGHT);
  const striped = surfaceOf(ROOM_WIDTH, WALL_HEIGHT);
  fill(striped, [0, 0, ROOM_WIDTH, WALL_HEIGHT], "#4a3f6e");
  for (let x = 0; x < ROOM_WIDTH; x += 14)
    fill(striped, [x, 0, 1, WALL_HEIGHT], "#574a80");
  return [
    papered("#4a2f58", "#5d3f6d"),
    papered("#12404a", "#1d5661"),
    bricks,
    papered("#1f4437", "#2b5848"),
    striped,
    null,
  ];
}

/** Each room's still picture, from the ground floor to the roof. */
export function drawRooms(random: () => number): readonly Surface[] {
  return DRAW_ROOMS.map((draw) => {
    const g = surfaceOf(ROOM_WIDTH, ROOM_HEIGHT);
    draw(g, random);
    return g;
  });
}
