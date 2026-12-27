import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { spritesEqual } from "@/lib/task-bots/sprite-sheet";

/**
 * A bot's mascot: a pixel figure drawn straight on the page, with nothing
 * behind it. What it is (its body, its colour, what it wears over its eyes
 * and on its head) is each a pure function of the bot's chat id unless a
 * person chose one in the bot's settings, so a rename changes none of it.
 * What its eyes are doing follows the bot ({@link MascotExpression}) and is
 * no part of who it is.
 *
 * Every saved part is an open name. A name this client has no art for falls
 * back per part: a shape or colour to the one the chat id gives, eyewear and
 * an accessory to nothing worn.
 */

const GRID = 10;

/** The bodies this client draws. */
export const MASCOT_SHAPES = [
  "blob",
  "flame",
  "ghost",
  "capsule",
  "cat",
  "sun",
] as const;
type MascotShape = (typeof MASCOT_SHAPES)[number];

/** What a mascot wears over its eyes; `none` is a choice to wear nothing. */
export const MASCOT_EYEWEAR = ["none", "glasses", "shades", "visor"] as const;
type MascotEyewear = (typeof MASCOT_EYEWEAR)[number];

/** What a mascot carries on its head; `none` is a choice to carry nothing. */
export const MASCOT_ACCESSORIES = [
  "none",
  "antenna",
  "antennae",
  "sprout",
  "bow",
  "sparkle",
  "flag",
  "horns",
  "halo",
] as const;
type MascotAccessory = (typeof MASCOT_ACCESSORIES)[number];

/**
 * The colours a bot that saved none is drawn in, picked by its chat id, and
 * the settings' quick row. Fixed: an entry added here moves the pick, which
 * recolours every bot that never chose a colour.
 */
export const MASCOT_DEFAULT_COLORS = [
  { name: "Blue", hex: "#6aa7f5" },
  { name: "Amber", hex: "#e3ad55" },
  { name: "Violet", hex: "#a78bf0" },
  { name: "Green", hex: "#63c58e" },
  { name: "Pink", hex: "#ee7fb6" },
  { name: "Teal", hex: "#4fc3c8" },
  { name: "Red", hex: "#f08a7a" },
] as const;

/**
 * Every colour a bot's settings offer: the defaults, then more, none of them
 * near the needs-you amber or the stopped red. A bot saves the colour itself,
 * never its place here, so this list can grow without recolouring a saved bot.
 */
export const MASCOT_COLOR_LINE_UP = [
  ...MASCOT_DEFAULT_COLORS,
  { name: "Lime", hex: "#a3d65c" },
  { name: "Cobalt", hex: "#4a6fe3" },
  { name: "Orchid", hex: "#d47ee6" },
  { name: "Slate", hex: "#8d9bb0" },
  { name: "Plum", hex: "#94529c" },
] as const;

const MASCOT_COLOR_HEX_PATTERN = /^#[0-9a-f]{6}$/;

function isMascotColorHex(value: string | null): value is string {
  return value !== null && MASCOT_COLOR_HEX_PATTERN.test(value);
}

/** A shape written as its left half, mirrored. */
function mirrored(rows: readonly string[]): readonly string[] {
  return rows.map((row) => row + [...row].reverse().join(""));
}

/**
 * Each body's cells, `#` filled, row 0 on top. A body fills the grid's width
 * and its lower eight rows, which leaves the two above for what it carries.
 */
const SHAPE_CELLS: Readonly<Record<MascotShape, readonly string[]>> = {
  blob: mirrored([
    ".....",
    ".....",
    "...##",
    ".####",
    "#####",
    "#####",
    "#####",
    "#####",
    "#####",
    ".####",
  ]),
  flame: mirrored([
    ".....",
    ".....",
    "....#",
    "...##",
    "..###",
    ".####",
    "#####",
    "#####",
    "#####",
    ".####",
  ]),
  ghost: mirrored([
    ".....",
    ".....",
    "..###",
    ".####",
    "#####",
    "#####",
    "#####",
    "#####",
    "#####",
    "##.##",
  ]),
  capsule: mirrored([
    ".....",
    ".....",
    "..###",
    ".####",
    ".####",
    ".####",
    ".####",
    ".####",
    ".####",
    "..###",
  ]),
  cat: mirrored([
    ".....",
    ".....",
    "#....",
    "##...",
    "#####",
    "#####",
    "#####",
    "#####",
    "#####",
    ".####",
  ]),
  sun: mirrored([
    ".....",
    ".....",
    "..###",
    ".####",
    "#####",
    "#####",
    "#####",
    "#####",
    ".####",
    "..###",
  ]),
};

/**
 * What a cell is drawn in: a step of the body's ramp, darkest first, or a
 * named part. `accessory` is the colour of what the mascot carries
 * ({@link ACCESSORY_COLOURS}).
 */
type MascotTone =
  | 0
  | 1
  | 2
  | 3
  | 4
  | "eye"
  | "white"
  | "lens"
  | "leaf"
  | "stem"
  | "accessory";

/** A mascot's cells by tone, `null` where the page shows. */
type MascotCells = ReadonlyArray<ReadonlyArray<MascotTone | null>>;

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

type Cells = readonly string[];

function isFilled(cells: Cells, x: number, y: number): boolean {
  return y >= 0 && y < GRID && x >= 0 && x < GRID && cells[y][x] === "#";
}

/** Each filled cell's distance in from the outside, the outline at 1. */
function depthsOf(cells: Cells): number[][] {
  const depth: number[][] = Array.from({ length: GRID }, () =>
    Array<number>(GRID).fill(0),
  );
  const queue: Array<readonly [number, number]> = [];
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      const edge = NEIGHBOURS.some(
        ([dx, dy]) => !isFilled(cells, x + dx, y + dy),
      );
      if (isFilled(cells, x, y) && edge) {
        depth[y][x] = 1;
        queue.push([x, y]);
      }
    }
  }
  for (let at = 0; at < queue.length; at++) {
    const [x, y] = queue[at];
    for (const [dx, dy] of NEIGHBOURS) {
      if (isFilled(cells, x + dx, y + dy) && depth[y + dy][x + dx] === 0) {
        depth[y + dy][x + dx] = depth[y][x] + 1;
        queue.push([x + dx, y + dy]);
      }
    }
  }
  return depth;
}

/**
 * A cell's step of the ramp: the outline darkest except where it faces up,
 * the cell inside it the base, deeper cells the light step, and the bottom
 * of the figure a step darker.
 */
function bodyTone(
  depth: number,
  facesUp: boolean,
  low: boolean,
): 0 | 1 | 2 | 3 {
  if (depth === 1) return facesUp ? 1 : 0;
  if (depth === 2) return low ? 1 : 2;
  return low ? 2 : 3;
}

/** The eyes' columns: each is one cell wide and two tall. */
const EYE_LEFT = 2;
const EYE_RIGHT = 7;

/** Where a body's eyes sit: their top row, and the outer column of each. */
interface MascotEyes {
  readonly y: number;
  readonly left: number;
  readonly right: number;
  /** How far bare eyes move in a glance: a cell, or none on a narrow body. */
  readonly glance: 0 | 1;
}

/**
 * Where the eyes go: the first row a little above the middle where both
 * eyes' two cells sit at depth 2 or more. A glance moves them a cell to the
 * right where that keeps them off the outline.
 */
function eyesOf(
  cells: Cells,
  depth: readonly number[][],
  top: number,
  bottom: number,
): MascotEyes {
  const middleRow = Math.round(top + (bottom - top) * 0.42);
  for (const dy of [0, 1, -1, 2]) {
    const y = middleRow + dy;
    const inside = (x: number): boolean =>
      [y, y + 1].every((row) => isFilled(cells, x, row) && depth[row][x] >= 2);
    if (inside(EYE_LEFT) && inside(EYE_RIGHT)) {
      return {
        y,
        left: EYE_LEFT,
        right: EYE_RIGHT,
        glance: inside(EYE_RIGHT + 1) ? 1 : 0,
      };
    }
  }
  throw new Error("a mascot body with no room for its eyes");
}

/** A body before anything is drawn on it. */
interface MascotBody {
  readonly cells: Cells;
  /** The body lit from above, with its highlight and without its eyes. */
  readonly tones: ReadonlyArray<ReadonlyArray<0 | 1 | 2 | 3 | 4 | null>>;
  readonly eyes: MascotEyes;
}

/**
 * A shape lit from above ({@link bodyTone}), with a highlight up and left of
 * the centre, and where its eyes go ({@link eyesOf}).
 */
function bodyOf(shape: MascotShape): MascotBody {
  const cells = SHAPE_CELLS[shape];
  const depth = depthsOf(cells);
  const filledRows = cells.flatMap((row, y) => (row.includes("#") ? [y] : []));
  const top = filledRows[0];
  const bottom = filledRows[filledRows.length - 1];
  const tones: Array<Array<0 | 1 | 2 | 3 | 4 | null>> = cells.map((row, y) =>
    [...row].map((_, x) =>
      isFilled(cells, x, y)
        ? bodyTone(
            depth[y][x],
            !isFilled(cells, x, y - 1),
            (y - top) / (bottom - top) > 0.82,
          )
        : null,
    ),
  );
  const eyes = eyesOf(cells, depth, top, bottom);
  const centre = GRID / 2 - 1;
  const shine = Math.max(top + 1, eyes.y - 2);
  const highlight: ReadonlyArray<readonly [number, number, 3 | 4]> = [
    [centre, shine, 4],
    [centre - 1, shine, 4],
    [centre, shine - 1, 3],
    [centre - 1, shine + 1, 3],
  ];
  for (const [x, y, tone] of highlight) {
    if (isFilled(cells, x, y) && depth[y][x] >= 2) tones[y][x] = tone;
  }
  return { cells, tones, eyes };
}

const BODIES = new Map<MascotShape, MascotBody>();

/** A shape's body, worked out once. */
function mascotBody(shape: MascotShape): MascotBody {
  let body = BODIES.get(shape);
  if (body === undefined) {
    body = bodyOf(shape);
    BODIES.set(shape, body);
  }
  return body;
}

/**
 * What a mascot's eyes are doing, which follows the bot and is no part of
 * its look: `idle` looks ahead, `working` looks around and blinks, and
 * `away` has them closed.
 */
export type MascotExpression = "idle" | "working" | "away";

/** How many beats `working` cycles through: ahead, a glance, ahead, a blink. */
const MASCOT_WORKING_BEATS = 4;

/** A mascot's eyes at one moment: its expression, and the beat of `working`. */
export interface MascotPose {
  readonly expression: MascotExpression;
  readonly beat: number;
}

/** A mascot looking ahead: how a picture that follows no bot is drawn. */
export const MASCOT_AT_REST: MascotPose = { expression: "idle", beat: 0 };

type Stamp = readonly [number, number, MascotTone];

/**
 * The face's cells over the body. The lens cells are the eye's own and the
 * cell inside each, so eyewear never widens the face; behind a dark lens the
 * eyes are hidden and its glint carries the pose instead. `glasses` is drawn
 * as wide eyes: a white around each pupil with nothing joining the two, and
 * no white while the eye is shut. Both pupils sit on the same side of their
 * whites, so the eyes look one way: down and right at rest, up and left on
 * the glance.
 */
function faceOf(
  eyes: MascotEyes,
  eyewear: MascotEyewear,
  pose: MascotPose,
): readonly Stamp[] {
  const { y, left, right } = eyes;
  const beat =
    pose.expression === "working" ? pose.beat % MASCOT_WORKING_BEATS : 0;
  const glance = beat === 1;
  const blink = beat === 3;
  const shut = pose.expression === "away";
  const lensColumns = [left, left + 1, right - 1, right];
  const closed: readonly Stamp[] = lensColumns.map((x) => [x, y + 1, "eye"]);
  const lenses = (tone: MascotTone): Stamp[] => [
    ...[y, y + 1].flatMap((row) =>
      lensColumns.map((x): Stamp => [x, row, tone]),
    ),
  ];
  const bridge = (tone: MascotTone): Stamp[] =>
    Array.from({ length: right - left - 3 }, (_, at): Stamp => [
      left + 2 + at,
      y,
      tone,
    ]);
  if (eyewear === "glasses") {
    const pupils: readonly Stamp[] = glance
      ? [
          [left, y, "eye"],
          [right - 1, y, "eye"],
        ]
      : [
          [left + 1, y + 1, "eye"],
          [right, y + 1, "eye"],
        ];
    return shut || blink ? closed : [...lenses("white"), ...pupils];
  }
  if (eyewear === "shades") {
    // On the glance the shades slip a row down the face and the eyes look
    // over them; on every other beat they sit over the eyes.
    const slip = glance ? 1 : 0;
    const frame: Stamp[] = [
      ...[y + slip, y + 1 + slip].flatMap((row) =>
        lensColumns.map((x): Stamp => [x, row, "lens"]),
      ),
      ...bridge("lens").map(([x, row, tone]): Stamp => [x, row + slip, tone]),
    ];
    if (shut) return frame;
    const glints: readonly Stamp[] = [
      [left, y + slip, "white"],
      [right - 1, y + slip, "white"],
    ];
    const over: readonly Stamp[] = glance
      ? [
          [left, y, "eye"],
          [right, y, "eye"],
        ]
      : [];
    return [...frame, ...glints, ...over];
  }
  if (eyewear === "visor") {
    const band = Array.from({ length: right - left + 1 }, (_, at): Stamp => [
      left + at,
      y,
      "lens",
    ]);
    return shut ? band : [...band, [left + 1 + beat, y, "white"]];
  }
  if (shut) return closed;
  if (blink) {
    return [
      [left, y + 1, "eye"],
      [right, y + 1, "eye"],
    ];
  }
  const shift = glance ? eyes.glance : 0;
  return [y, y + 1].flatMap((row): Stamp[] => [
    [left + shift, row, "eye"],
    [right + shift, row, "eye"],
  ]);
}

/**
 * What a mascot carries, as cells above its body: `top` is the first filled
 * row of a column.
 */
function accessoryOf(
  accessory: MascotAccessory,
  top: (x: number) => number,
): readonly Stamp[] {
  switch (accessory) {
    case "none":
      return [];
    case "antenna":
      return [
        [4, top(4) - 1, 0],
        [4, top(4) - 2, "accessory"],
      ];
    case "antennae":
      return [2, 7].flatMap((x): Stamp[] => [
        [x, top(x) - 1, 1],
        [x, top(x) - 2, 3],
      ]);
    case "sprout":
      return [
        [4, top(4) - 1, "stem"],
        [5, top(4) - 2, "leaf"],
        [3, top(4) - 2, "leaf"],
      ];
    case "bow": {
      const y = top(6) - 1;
      return [
        [5, y, "accessory"],
        [7, y, "accessory"],
        [6, y, 0],
        [5, y - 1, "accessory"],
        [7, y - 1, "accessory"],
      ];
    }
    case "sparkle":
      return [
        [7, 0, "accessory"],
        [6, 1, "accessory"],
        [7, 1, "accessory"],
        [8, 1, "accessory"],
        [7, 2, "accessory"],
      ];
    case "flag": {
      const y = top(5) - 1;
      return [
        [5, y, 0],
        [5, y - 1, 0],
        [6, y - 1, "accessory"],
        [7, y - 1, "accessory"],
      ];
    }
    case "horns":
      return [1, 8].flatMap((x): Stamp[] => [
        [x, top(x) - 1, "accessory"],
        [x, top(x) - 2, "accessory"],
      ]);
    case "halo": {
      const y = Math.max(top(4) - 2, 0);
      return [3, 4, 5, 6].map((x): Stamp => [x, y, "accessory"]);
    }
  }
}

/** What a mascot is drawn as: a body in a ramp, and what it wears. */
export interface MascotLook {
  readonly shape: MascotShape;
  readonly ramp: MascotRamp;
  readonly eyewear: MascotEyewear;
  readonly accessory: MascotAccessory;
}

/**
 * A mascot's cells in one pose: its body, its face over it, and what it
 * carries in the empty cells above.
 */
function mascotCells(look: MascotLook, pose: MascotPose): MascotCells {
  const body = mascotBody(look.shape);
  const cells: Array<Array<MascotTone | null>> = body.tones.map((row) => [
    ...row,
  ]);
  for (const [x, y, tone] of faceOf(body.eyes, look.eyewear, pose)) {
    cells[y][x] = tone;
  }
  const top = (x: number): number => {
    const first = body.cells.findIndex((row) => row[x] === "#");
    return first === -1 ? GRID : first;
  };
  for (const [x, y, tone] of accessoryOf(look.accessory, top)) {
    const free = x >= 0 && x < GRID && y >= 0 && y < GRID;
    if (free && !isFilled(body.cells, x, y)) cells[y][x] = tone;
  }
  return cells;
}

const SMALL_GRID = 7;

/**
 * Each body at the smallest size, where a cell of the full drawing would be
 * one pixel: seven cells wide, on rows 1 to 6, with row 0 for what it
 * carries.
 */
const SMALL_SHAPE_CELLS: Readonly<Record<MascotShape, readonly string[]>> = {
  blob: [".#####.", "#######", "#######", "#######", "#######", ".#####."],
  flame: ["...#...", "..###..", ".#####.", "#######", "#######", ".#####."],
  ghost: [".#####.", "#######", "#######", "#######", "#######", "#.#.#.#"],
  capsule: ["..###..", ".#####.", ".#####.", ".#####.", ".#####.", "..###.."],
  cat: ["#.....#", "#######", "#######", "#######", "#######", ".#####."],
  sun: ["..###..", ".#####.", "#######", "#######", ".#####.", "..###.."],
};

/** The row the small drawing's eyes sit on; the flame's are below its tip. */
function smallEyeRow(shape: MascotShape): number {
  return shape === "flame" ? 4 : 3;
}

/** The small drawing's eyes, as columns of its eye row. */
function smallEyesOf(
  shut: boolean,
  blink: boolean,
  glance: boolean,
): ReadonlyArray<readonly [number, MascotTone]> {
  if (shut) {
    return [
      [2, 1],
      [4, 1],
    ];
  }
  if (blink) return [];
  const shift = glance ? 1 : 0;
  return [
    [2 + shift, "eye"],
    [4 + shift, "eye"],
  ];
}

/**
 * The small face: one row. Bare eyes sit a cell either side of the middle;
 * wide eyes are a white and a pupil each, the pupils on the same side.
 */
function smallFaceOf(
  eyewear: MascotEyewear,
  pose: MascotPose,
): ReadonlyArray<readonly [number, MascotTone]> {
  const beat =
    pose.expression === "working" ? pose.beat % MASCOT_WORKING_BEATS : 0;
  const shut = pose.expression === "away";
  const blink = beat === 3;
  const band = (tone: MascotTone): Array<readonly [number, MascotTone]> =>
    [1, 2, 3, 4, 5].map((x) => [x, tone]);
  if (eyewear === "shades") {
    return shut ? band("lens") : [...band("lens"), [1 + beat, "white"]];
  }
  if (eyewear === "visor") {
    return shut ? band("lens") : [...band("lens"), [2 + beat, "white"]];
  }
  const glance = beat === 1;
  if (eyewear === "none" || shut || blink) {
    return smallEyesOf(shut, blink, glance);
  }
  return glance
    ? [
        [1, "eye"],
        [2, "white"],
        [4, "eye"],
        [5, "white"],
      ]
    : [
        [1, "white"],
        [2, "eye"],
        [4, "white"],
        [5, "eye"],
      ];
}

/** What the small drawing carries, on its top row. */
const SMALL_ACCESSORY_CELLS: Readonly<
  Record<MascotAccessory, ReadonlyArray<readonly [number, MascotTone]>>
> = {
  none: [],
  antenna: [[3, "accessory"]],
  antennae: [
    [1, 3],
    [5, 3],
  ],
  sprout: [
    [2, "leaf"],
    [3, "stem"],
    [4, "leaf"],
  ],
  bow: [
    [4, "accessory"],
    [5, "accessory"],
  ],
  sparkle: [[5, "accessory"]],
  flag: [
    [3, 0],
    [4, "accessory"],
  ],
  horns: [
    [0, "accessory"],
    [6, "accessory"],
  ],
  halo: [
    [2, "accessory"],
    [3, "accessory"],
    [4, "accessory"],
  ],
};

/**
 * The mascot at the smallest size in one pose: the same body, face and
 * accessory, each drawn in as few cells as still read at two pixels a cell.
 */
function smallMascotCells(look: MascotLook, pose: MascotPose): MascotCells {
  const rows = SMALL_SHAPE_CELLS[look.shape];
  const filled = (x: number, y: number): boolean =>
    y >= 1 && y <= rows.length && rows[y - 1][x] === "#";
  const cells: Array<Array<MascotTone | null>> = Array.from(
    { length: SMALL_GRID },
    (_, y) =>
      Array.from({ length: SMALL_GRID }, (__, x): MascotTone | null => {
        if (!filled(x, y)) return null;
        if (y === rows.length) return 0;
        if (!filled(x, y - 1)) return 3;
        return filled(x - 1, y) && filled(x + 1, y) ? 2 : 1;
      }),
  );
  const eyeRow = smallEyeRow(look.shape);
  for (const [x, tone] of smallFaceOf(look.eyewear, pose)) {
    cells[eyeRow][x] = tone;
  }
  for (const [x, tone] of SMALL_ACCESSORY_CELLS[look.accessory]) {
    cells[0][x] = tone;
  }
  return cells;
}

/** The colours a mascot's body is drawn in. */
interface MascotRamp {
  /** The body's hue, in degrees. */
  readonly hue: number;
  /** Darkest first: outline, shade, base, light, highlight. */
  readonly tones: readonly [string, string, string, string, string];
  /** `null` leaves the eyes open to what is behind the mascot. */
  readonly eye: string | null;
  /** The white of a wide eye, and a glint on a dark lens. */
  readonly white: string;
  /** A dark lens, or `null` for one left open. */
  readonly lens: string | null;
}

function hsl(hue: number, saturation: number, lightness: number): string {
  const h = Math.round(((hue % 360) + 360) % 360);
  const s = Math.round(Math.min(Math.max(saturation, 0), 100));
  const l = Math.round(Math.min(Math.max(lightness, 0), 100));
  return `hsl(${String(h)} ${String(s)}% ${String(l)}%)`;
}

/**
 * A hue's ramp around a base lightness: the darker steps lean cooler and the
 * lighter warmer and paler, as a pixel-art ramp does.
 */
function rampAround(hue: number, saturation: number, base: number): MascotRamp {
  return {
    hue,
    tones: [
      hsl(hue - 6, saturation, base - 22),
      hsl(hue - 3, saturation, base - 11),
      hsl(hue, saturation, base),
      hsl(hue + 3, Math.max(saturation - 8, 10), Math.min(base + 12, 88)),
      hsl(hue + 6, Math.max(saturation - 20, 8), Math.min(base + 24, 95)),
    ],
    eye: hsl(hue, 45, 9),
    white: hsl(hue, 30, 97),
    lens: LENS_COLOUR,
  };
}

/**
 * The colour of a mascot drawn in ink: the text colour of where it sits, with
 * no shading and its eyes left open.
 */
export const MASCOT_INK = "currentColor";

function inkRamp(ink: string): MascotRamp {
  return {
    hue: 0,
    tones: [ink, ink, ink, ink, ink],
    eye: null,
    white: ink,
    lens: null,
  };
}

const INK_RAMP = inkRamp(MASCOT_INK);

/** A dark lens on a body of any colour. */
const LENS_COLOUR = hsl(220, 12, 7);
const LEAF_COLOUR = hsl(128, 62, 56);
const STEM_COLOUR = hsl(134, 55, 36);

/**
 * Each accessory's own colour, as hue, saturation and lightness: an
 * antenna's red light, a pink bow, a gold sparkle, an orange flag, tan horns
 * and a gold halo, each mid enough to read on a light page and a dark one.
 * A sprout and a pair of antennae have no entry: the one is green, the other
 * the body's own steps.
 */
const ACCESSORY_COLOURS: Readonly<
  Partial<Record<MascotAccessory, readonly [number, number, number]>>
> = {
  antenna: [2, 85, 60],
  bow: [334, 80, 62],
  sparkle: [46, 96, 56],
  flag: [22, 95, 58],
  horns: [32, 38, 60],
  halo: [48, 96, 60],
};

/** How close two hues are before an accessory is lost on its body, in degrees. */
const SAME_HUE_WITHIN = 28;

/**
 * The colour of what a mascot carries: its accessory's own, a step lighter
 * on a body of nearly the same hue so it still reads apart from it.
 */
function accessoryColour(look: MascotLook): string {
  const [hue, saturation, lightness] = ACCESSORY_COLOURS[look.accessory] ?? [
    0, 0, 96,
  ];
  const apart = Math.abs(((((hue - look.ramp.hue) % 360) + 540) % 360) - 180);
  return hsl(
    hue,
    saturation,
    apart < SAME_HUE_WITHIN ? Math.min(lightness + 16, 92) : lightness,
  );
}

/** A tone's colour, or `null` for one left open. */
function fillOf(tone: MascotTone, look: MascotLook): string | null {
  switch (tone) {
    case "eye":
      return look.ramp.eye;
    case "white":
      return look.ramp.white;
    case "lens":
      return look.ramp.lens;
    case "leaf":
      return LEAF_COLOUR;
    case "stem":
      return STEM_COLOUR;
    case "accessory":
      return accessoryColour(look);
    default:
      return look.ramp.tones[tone];
  }
}

/** A `#rrggbb` colour's hue (degrees) and HSL saturation and lightness (percent). */
function hexToHsl(hex: string): readonly [number, number, number] {
  const r = Number.parseInt(hex.slice(1, 3), 16) / 255;
  const g = Number.parseInt(hex.slice(3, 5), 16) / 255;
  const b = Number.parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  const chroma = max - min;
  if (chroma === 0) return [0, 0, lightness * 100];
  const saturation = chroma / (1 - Math.abs(2 * lightness - 1));
  let sector = (r - g) / chroma + 4;
  if (max === r) sector = ((g - b) / chroma) % 6;
  else if (max === g) sector = (b - r) / chroma + 2;
  return [sector * 60, saturation * 100, lightness * 100];
}

/**
 * The darkest and lightest base a body is drawn at. They bound the art's
 * tones to the two the mascots were drawn and looked at in; they prove no
 * contrast.
 */
const BASE_LIGHTNESS_MIN = 48;
const BASE_LIGHTNESS_MAX = 68;
/** The most saturated a body is drawn. */
const BASE_SATURATION_MAX = 85;

/**
 * Ramps already worked out, by colour. Bounded, since any `#rrggbb` a bot
 * saved is drawn and this module also runs for the life of the desktop shell.
 */
const RAMPS = new Map<string, MascotRamp>();
const MAX_RAMPS = 256;

/**
 * The ramp a saved colour is drawn in: on its own hue and saturation, around
 * its own lightness held within the bounds above. One rule for every colour,
 * whether or not a bot's settings still offer it.
 */
function mascotRampOf(hex: string): MascotRamp {
  if (hex === MASCOT_INK) return INK_RAMP;
  const known = RAMPS.get(hex);
  if (known !== undefined) return known;
  const [hue, saturation, lightness] = hexToHsl(hex);
  const ramp = rampAround(
    hue,
    Math.min(saturation, BASE_SATURATION_MAX),
    Math.min(Math.max(lightness, BASE_LIGHTNESS_MIN), BASE_LIGHTNESS_MAX),
  );
  RAMPS.set(hex, ramp);
  if (RAMPS.size > MAX_RAMPS) {
    const oldest = RAMPS.keys().next();
    if (!oldest.done) RAMPS.delete(oldest.value);
  }
  return ramp;
}

/**
 * FNV-1a 32-bit over `salt` then the id, finished with murmur3's mixer, so
 * what a bot's id gives it stays fixed.
 */
function saltedHash(salt: string, botId: string): number {
  const input = `${salt}:${botId}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/** The body a bot shows when nothing was chosen, from its id alone. */
function ownMascotShape(chatId: string): MascotShape {
  return MASCOT_SHAPES[
    saltedHash("mascot-shape", chatId) % MASCOT_SHAPES.length
  ];
}

/**
 * One of `options` from a hash: the first, wearing nothing, for
 * `plainPerMille` ids in a thousand, and the rest shared evenly.
 */
function ownPart<Part extends string>(
  hash: number,
  plainPerMille: number,
  options: readonly [Part, ...Part[]],
): Part {
  if (hash % 1000 < plainPerMille) return options[0];
  return options[1 + ((hash >>> 10) % (options.length - 1))];
}

/** Most mascots wear nothing over their eyes. */
const EYEWEAR_PLAIN_PER_MILLE = 600;
/** A third of mascots carry nothing. */
const ACCESSORY_PLAIN_PER_MILLE = 340;

/** What a bot wears over its eyes when nothing was chosen. */
function ownMascotEyewear(chatId: string): MascotEyewear {
  return ownPart(
    saltedHash("mascot-eyewear", chatId),
    EYEWEAR_PLAIN_PER_MILLE,
    MASCOT_EYEWEAR,
  );
}

/** What a bot carries when nothing was chosen. */
function ownMascotAccessory(chatId: string): MascotAccessory {
  return ownPart(
    saltedHash("mascot-accessory", chatId),
    ACCESSORY_PLAIN_PER_MILLE,
    MASCOT_ACCESSORIES,
  );
}

/** The colour a bot shows when none was chosen, from its id alone. */
function ownMascotColor(chatId: string): string {
  return MASCOT_DEFAULT_COLORS[
    saltedHash("mascot-color", chatId) % MASCOT_DEFAULT_COLORS.length
  ].hex;
}

/** The option `name` names, or `null` for a name this client has no art for. */
function drawnPart<Part extends string>(
  options: readonly Part[],
  name: string,
): Part | null {
  return options.find((option) => option === name) ?? null;
}

/**
 * A worn part: `own` when nothing was saved, and the first option (wearing
 * nothing) for a saved name this client has no art for.
 */
function wornPart<Part extends string>(
  options: readonly [Part, ...Part[]],
  saved: string | null,
  own: Part,
): Part {
  if (saved === null) return own;
  return drawnPart(options, saved) ?? options[0];
}

/**
 * A bot's mascot: each part its saved appearance names, else the one its
 * chat id gives it. A saved name this client cannot draw takes the id's
 * shape or colour, and nothing worn.
 */
export function chatMascot(
  chatId: string,
  appearance: ChatAppearance | null,
): MascotLook {
  const shape = appearance?.mark?.shape ?? null;
  return {
    shape:
      (shape === null ? null : drawnPart(MASCOT_SHAPES, shape)) ??
      ownMascotShape(chatId),
    ramp: mascotRampOf(chatMascotColor(chatId, appearance)),
    eyewear: wornPart(
      MASCOT_EYEWEAR,
      appearance?.eyewear ?? null,
      ownMascotEyewear(chatId),
    ),
    accessory: wornPart(
      MASCOT_ACCESSORIES,
      appearance?.accessory ?? null,
      ownMascotAccessory(chatId),
    ),
  };
}

/**
 * The colour a bot is drawn in: the saved one, else the colour it was
 * created with, else the one its chat id gives it. The settings' colour row
 * presses this one.
 */
export function chatMascotColor(
  chatId: string,
  appearance: ChatAppearance | null,
): string {
  const color = appearance?.color ?? null;
  if (color === MASCOT_INK || isMascotColorHex(color)) return color;
  const createdColor = appearance?.createdColor ?? null;
  return isMascotColorHex(createdColor) ? createdColor : ownMascotColor(chatId);
}

/**
 * `appearance` with each part it did not save plain: the first body, wearing
 * and carrying nothing, in ink.
 */
export function plainChatAppearance(
  appearance: ChatAppearance | null,
): ChatAppearance {
  return {
    ...appearance,
    mark: appearance?.mark ?? { kind: "mascot", shape: MASCOT_SHAPES[0] },
    color: appearance?.color ?? MASCOT_INK,
    eyewear: appearance?.eyewear ?? "none",
    accessory: appearance?.accessory ?? "none",
  };
}

/** `look` for a drawing made off the page, which has no text colour to take. */
export function inkedMascot(look: MascotLook, ink: string): MascotLook {
  return look.ramp === INK_RAMP ? { ...look, ramp: inkRamp(ink) } : look;
}

/**
 * The appearance a bot's settings start from: each part it saved, and for a
 * part it did not, the one it is drawn with, so the mascot it was drawn with
 * is the one Save keeps.
 */
export function savedChatAppearance(
  chatId: string,
  appearance: ChatAppearance | null,
): ChatAppearance {
  return {
    mark: appearance?.mark ?? {
      kind: "mascot",
      shape: ownMascotShape(chatId),
    },
    color: chatMascotColor(chatId, appearance),
    eyewear: appearance?.eyewear ?? ownMascotEyewear(chatId),
    accessory: appearance?.accessory ?? ownMascotAccessory(chatId),
    createdColor: appearance?.createdColor ?? ownMascotColor(chatId),
    sprite: appearance?.sprite ?? null,
  };
}

/** Whether two appearances draw `chatId` the same: its mascot, colour and icon. */
export function drawsSameMascot(
  chatId: string,
  one: ChatAppearance | null,
  other: ChatAppearance | null,
): boolean {
  const a = chatMascot(chatId, one);
  const b = chatMascot(chatId, other);
  return (
    a.shape === b.shape &&
    a.eyewear === b.eyewear &&
    a.accessory === b.accessory &&
    chatMascotColor(chatId, one) === chatMascotColor(chatId, other) &&
    spritesEqual(one?.sprite, other?.sprite)
  );
}

/**
 * A mascot rolled in one go from `random` (as `Math.random` answers): any
 * body and any colour on offer, with eyewear and an accessory at the odds a
 * bot's own are given, so most rolls are not busy. Never the mascot
 * `current` draws: a roll that lands on it takes the next colour.
 */
export function rolledChatAppearance(
  chatId: string,
  current: ChatAppearance,
  random: () => number,
): ChatAppearance {
  const roll = (): number => Math.floor(random() * 2 ** 32);
  const colorAt = roll() % MASCOT_COLOR_LINE_UP.length;
  const rolled: ChatAppearance = {
    mark: {
      kind: "mascot",
      shape: MASCOT_SHAPES[roll() % MASCOT_SHAPES.length],
    },
    color: MASCOT_COLOR_LINE_UP[colorAt].hex,
    eyewear: ownPart(roll(), EYEWEAR_PLAIN_PER_MILLE, MASCOT_EYEWEAR),
    accessory: ownPart(roll(), ACCESSORY_PLAIN_PER_MILLE, MASCOT_ACCESSORIES),
    createdColor: current.createdColor ?? null,
  };
  if (!drawsSameMascot(chatId, rolled, current)) return rolled;
  const next =
    MASCOT_COLOR_LINE_UP[(colorAt + 1) % MASCOT_COLOR_LINE_UP.length];
  return { ...rolled, color: next.hex };
}

/**
 * A mascot's square of cells in `pose`, each its CSS colour or `null` for
 * none: what a picture drawn off the page (a system notification's) paints.
 */
export function mascotFills(
  look: MascotLook,
  pose: MascotPose,
): ReadonlyArray<ReadonlyArray<string | null>> {
  return mascotCells(look, pose).map((row) =>
    row.map((tone) => (tone === null ? null : fillOf(tone, look))),
  );
}

/**
 * The small 7×7 mascot grid in `pose`, each cell its CSS colour or `null` for
 * none: the same pixels `drawMascotMark` draws at 14px/16px (2px per cell).
 */
export function smallMascotFills(
  look: MascotLook,
  pose: MascotPose,
): ReadonlyArray<ReadonlyArray<string | null>> {
  return smallMascotCells(look, pose).map((row) =>
    row.map((tone) => (tone === null ? null : fillOf(tone, look))),
  );
}

/** The avatar sizes a mascot is drawn at, in CSS pixels. */
export type MascotMarkSize = 14 | 16 | 24 | 32 | 40 | 64;

/**
 * Each size's drawing: its cells, and a cell's side in whole CSS pixels. The
 * largest cell that fits is used, so the figure takes most of the avatar,
 * and the smallest size has a drawing of its own.
 */
function cellsAt(
  look: MascotLook,
  size: MascotMarkSize,
  pose: MascotPose,
): { readonly cells: MascotCells; readonly cell: number } {
  switch (size) {
    case 14:
    case 16:
      return { cells: smallMascotCells(look, pose), cell: 2 };
    case 24:
      return { cells: mascotCells(look, pose), cell: 2 };
    case 32:
      return { cells: mascotCells(look, pose), cell: 3 };
    case 40:
      return { cells: mascotCells(look, pose), cell: 4 };
    case 64:
      return { cells: mascotCells(look, pose), cell: 6 };
  }
}

export interface MascotMarkDrawing {
  readonly viewBox: string;
  /** One path per colour, each a run of whole-pixel squares. */
  readonly layers: ReadonlyArray<{
    readonly fill: string;
    readonly path: string;
  }>;
}

// Bound retained drawings while allowing recently seen mascots to be reused.
const MASCOT_DRAWING_CACHE_LIMIT = 256;
// Discarded renders may change eviction order, but each value is pure for its key.
const mascotDrawings = new Map<string, MascotMarkDrawing>();

/** The mascot in whole CSS pixels at `size`, centred on the avatar. */
export function drawMascotMark(
  look: MascotLook,
  size: MascotMarkSize,
  pose: MascotPose,
): MascotMarkDrawing {
  const key = JSON.stringify([
    look.shape,
    look.eyewear,
    look.accessory,
    String(look.ramp.hue),
    ...look.ramp.tones,
    look.ramp.eye,
    look.ramp.white,
    size,
    pose.expression,
    String(pose.beat),
  ]);
  const cached = mascotDrawings.get(key);
  if (cached !== undefined) {
    mascotDrawings.delete(key);
    mascotDrawings.set(key, cached);
    return cached;
  }
  const { cells, cell } = cellsAt(look, size, pose);
  const offset = (size - cells.length * cell) / 2;
  const paths = new Map<string, string[]>();
  for (const [y, row] of cells.entries()) {
    for (const [x, tone] of row.entries()) {
      if (tone === null) continue;
      const fill = fillOf(tone, look);
      if (fill === null) continue;
      const squares = paths.get(fill) ?? [];
      squares.push(
        `M${String(offset + x * cell)} ${String(offset + y * cell)}h${String(cell)}v${String(cell)}h-${String(cell)}z`,
      );
      paths.set(fill, squares);
    }
  }
  const drawing = {
    viewBox: `0 0 ${String(size)} ${String(size)}`,
    layers: [...paths].map(([fill, squares]) => ({
      fill,
      path: squares.join(""),
    })),
  };
  if (mascotDrawings.size >= MASCOT_DRAWING_CACHE_LIMIT) {
    const oldest = mascotDrawings.keys().next().value;
    if (oldest !== undefined) mascotDrawings.delete(oldest);
  }
  mascotDrawings.set(key, drawing);
  return drawing;
}
