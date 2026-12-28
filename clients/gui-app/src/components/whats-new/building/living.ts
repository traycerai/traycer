import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import {
  clamp,
  easeOut,
  fill,
  glyph,
  mascotLook,
  type Surface,
} from "./pixels";
import { ROOM_WIDTH, socketAt } from "./rooms";
import {
  CALL,
  CALL_ENDS,
  CALL_STARTS,
  FLOOR,
  TOUR_SERVICES,
  type WhatsNewOpening,
} from "./scene";

/** How long one service's cable stays plugged in, in seconds. */
const CALL_SECONDS = 3;
/** Where the three sandboxes stand on the roof. */
export const SANDBOXES = [144, 196, 248] as const;

/** Who stands on a floor: across, above the floor, and how they look. */
export type Resident = readonly [x: number, up: number, look: ChatAppearance];

export const RESIDENTS: ReadonlyArray<readonly Resident[]> = [
  [
    [208, 12, mascotLook("cat", "#e3ad55", "none", "glasses")],
    [232, 12, mascotLook("blob", "#63c58e", "sprout", "none")],
    [256, 12, mascotLook("sun", "#ee7fb6", "bow", "none")],
  ],
  [
    [222, 0, mascotLook("sun", "#e3ad55", "none", "none")],
    [252, 0, mascotLook("ghost", "#63c58e", "none", "glasses")],
  ],
  [[246, 0, mascotLook("capsule", "#6aa7f5", "antennae", "visor")]],
  [
    [196, 0, mascotLook("blob", "#f08a7a", "none", "shades")],
    [250, 0, mascotLook("cat", "#4fc3c8", "flag", "none")],
  ],
  [
    [142, 0, mascotLook("sun", "#e3ad55", "horns", "none")],
    [208, 0, mascotLook("ghost", "#63c58e", "none", "shades")],
  ],
  [
    [SANDBOXES[1], 8, mascotLook("blob", "#e3ad55", "none", "visor")],
    [SANDBOXES[2], 8, mascotLook("cat", "#ee7fb6", "antenna", "none")],
  ],
];

/** Where the bots of the setup stand: across, and above the floor. */
export const CREW_AT: ReadonlyArray<readonly [x: number, up: number]> = [
  [208, 12],
  [232, 12],
  [256, 12],
  [86, 0],
  [62, 0],
  [38, 0],
];

export const CREW_ON_THE_BENCH = 3;

/** How many boxes fit beside the bot that brings them in. */
export const BOXES = 12;
const BOX_COLORS = ["#c99a5f", "#b98650", "#d6aa70"];

/** The person's earlier work in boxes, each `landed` from 0 to 1. */
export function drawBoxes(g: Surface, landed: readonly number[]): void {
  landed.forEach((there, i) => {
    if (there <= 0) return;
    const row = Math.floor(i / 5);
    const x = 14 + (i % 5) * 17 + row * 8;
    const y = 104 - 12 * (row + 1) - Math.round((1 - there) * 80);
    fill(g, [x, y, 16, 12], BOX_COLORS[i % BOX_COLORS.length]);
    fill(g, [x, y, 16, 1], "#ecc98f");
    fill(g, [x + 15, y, 1, 12], "#7d5532");
    fill(g, [x, y + 11, 16, 1], "#7d5532");
    fill(g, [x + 7, y, 3, 5], "#f3e3bd");
  });
}

/** A pull request, as the factory's belt carries it. */
const PULL_REQUEST = [
  "###..#..",
  "#.#.##..",
  "###..###",
  ".#....#.",
  ".#....#.",
  "###..###",
  "#.#..#.#",
  "###..###",
];
const PULL_REQUEST_COLOR = "#a78bf0";
/** Accounts, connectors and skills, on the environment's wall. */
const SETUP_GLYPHS: ReadonlyArray<readonly string[]> = [
  [
    "..####..",
    ".######.",
    ".######.",
    "..####..",
    "...##...",
    ".######.",
    "########",
    "########",
  ],
  [
    "..#..#..",
    "..#..#..",
    ".######.",
    ".######.",
    ".######.",
    "..####..",
    "...##...",
    "...##...",
  ],
  [
    "........",
    "###..###",
    "#..##..#",
    "#..##..#",
    "#..##..#",
    "#..##..#",
    "###..###",
    "...##...",
  ],
];

function marquee(g: Surface, t: number): void {
  for (let i = 0; i < 7; i++) {
    for (const x of [123, 175]) {
      const lit = Math.floor(t * 3 + i) % 5 !== 0;
      fill(g, [x, 30 + i * 8, 2, 2], lit ? "#ffe9b8" : "#fffdf2");
    }
  }
}

function cable(
  g: Surface,
  index: number,
  cableState: { readonly hot: boolean; readonly since: number },
): void {
  const { hot, since } = cableState;
  const [x, y] = socketAt(index);
  const from = [x + 15, y + 22];
  const color = TOUR_SERVICES[index].color;
  if (hot) {
    fill(g, [x - 1, y - 1, 32, 20], color);
    fill(g, [x, y, 30, 18], "#20363d");
  }
  const cells = 46;
  const reach = hot ? easeOut(since / 0.7) : 1;
  const sag = (26 + index * 3) * (hot ? 0.55 : 0.32);
  for (let k = 0; k <= cells * reach; k++) {
    const p = k / cells;
    // An idle cable shows only its first few cells, tucked under its socket.
    if (!hot && (p < 0.02 || p > 0.12)) continue;
    const pulse = hot && Math.abs(((since * 0.9) % 1) - p) < 0.05;
    const live = pulse ? "#ffffff" : color;
    fill(
      g,
      [
        from[0] + (78 - from[0]) * p,
        from[1] + (80 - from[1]) * p + Math.sin(Math.PI * p) * sag,
        2,
        2,
      ],
      hot ? live : "#2a4a52",
    );
  }
  fill(g, [from[0] - 1, from[1] - 2, 3, 3], hot ? "#ffffff" : "#3a5c64");
}

/** Who the switchboard has on the line: each in turn, one of them, or nobody. */
export type Caller = "each" | "team-chat" | "nobody";

function switchboard(g: Surface, t: number, caller: Caller): void {
  const turn = Math.floor(t / CALL_SECONDS) % TOUR_SERVICES.length;
  const at = caller === "each" ? turn : 0;
  const since = caller === "each" ? t % CALL_SECONDS : t;
  TOUR_SERVICES.forEach((_service, index) => {
    cable(g, index, { hot: caller !== "nobody" && index === at, since });
  });
  if (caller === "nobody") return;
  fill(g, [69, 73, 14, 5], TOUR_SERVICES[at].color);
  fill(g, [70, 74, (Math.floor(t * 5) % 9) + 2, 1], "#0d1a1e");
  fill(g, [70, 76, 8, 1], "#0d1a1e");
}

function paperEnvironmentWall(g: Surface): void {
  fill(g, [0, 0, ROOM_WIDTH, 98], "#4a3f6e");
  for (let x = 0; x < ROOM_WIDTH; x += 14) fill(g, [x, 0, 1, 74], "#574a80");
  fill(g, [0, 76, ROOM_WIDTH, 22], "#372f54");
}

/** The middle of each computer on the environment's desks. */
const COMPUTERS_AT = [118, 177, 245];

function environmentRoom(
  g: Surface,
  furniture: HTMLCanvasElement,
  t: number,
): void {
  paperEnvironmentWall(g);
  g.drawImage(furniture, 0, 0);
  const color = "#c9b0ff";
  SETUP_GLYPHS.forEach((rows, i) => {
    const x = COMPUTERS_AT[i] - 12;
    fill(g, [x, 13, 24, 22], "#141c26");
    fill(g, [x, 13, 24, 1], color);
    glyph(g, rows, { x: x + 4, y: 16, scale: 2 }, color);
  });
  COMPUTERS_AT.forEach((x, i) => {
    for (let y = 42; y < 58; y += 3) {
      if ((y / 3 + Math.floor(t * 8)) % 3 <= 0.9) continue;
      fill(g, [x, y + (Math.floor(t * 12) % 3), 1, 1], color);
    }
    const screen = [
      [107, 65],
      [167, 59],
      [233, 56],
    ][i];
    for (let k = 0; k < 4; k++) {
      const width = 6 + ((k * 7 + i * 5 + Math.floor(t * 2)) % 12);
      fill(g, [screen[0] + 1, screen[1] + 1 + k * 3, width, 1], color);
    }
  });
}

/**
 * When Pixel's sandbox falls asleep, in seconds after the floor's light came
 * on. The person's message wakes it.
 */
export const SANDBOX_SLEEPS = 2.9;
/** When the laptop is shut, as it is in the page's picture over it. */
export const LAPTOP_SHUTS = 1;
/** Pixel's sandbox starts as it gets there from the laptop. */
const SANDBOX_STARTS = LAPTOP_SHUTS + 0.2;

function roofLights(
  g: Surface,
  t: number,
  { lit, asleep }: { readonly lit: boolean; readonly asleep: boolean },
): void {
  for (let i = 0; i <= 22; i++) {
    const x = 7 + i * 12.1;
    const y = 30 + Math.sin((Math.PI * i) / 22) * 9;
    fill(g, [x, y, 1, 1], "#40535a");
    if (i % 2 === 0) continue;
    const twinkles = Math.floor(t * 2 + i) % 6 !== 0;
    fill(g, [x - 1, y + 1, 2, 3], twinkles ? "#ffd98a" : "#fff6da");
  }
  fill(g, [40, 84, 30, 2], "#aebcc2");
  // The laptop is shut once the sandboxes take over.
  if (lit && t >= LAPTOP_SHUTS) fill(g, [42, 81, 26, 3], "#8b9aa3");
  else {
    fill(g, [42, 65, 26, 19], "#8b9aa3");
    fill(g, [44, 67, 22, 15], "#0f2a31");
    for (let k = 0; k < 4; k++) {
      fill(g, [46, 69 + k * 3, 6 + ((k * 5) % 11), 1], "#9eebf2");
    }
  }
  // A sandbox is a computer in the cloud: a screen, on a cloud.
  SANDBOXES.forEach((x, i) => {
    fill(g, [x - 22, 46, 44, 40], "#8b9aa3");
    fill(g, [x - 22, 46, 44, 1], "#cfdbe0");
    const on = lit && (i > 0 || (t >= SANDBOX_STARTS && !asleep));
    fill(g, [x - 20, 48, 40, 36], on ? "#0f2a31" : "#081216");
    if (!on) return;
    for (let k = 0; k < 7; k++) {
      const width = 8 + ((k * 11 + i * 7 + Math.floor(t * 3)) % 26);
      fill(g, [x - 17, 51 + k * 4, width, 1], k % 3 ? "#9eebf2" : "#63e0a4");
    }
  });
}

const CODE = [
  [6, "#a78bf0"],
  [18, "#cfe3e6"],
  [24, "#63c58e"],
  [14, "#cfe3e6"],
  [20, "#e3ad55"],
  [10, "#a78bf0"],
  [26, "#cfe3e6"],
  [16, "#63c58e"],
] as const;

/** The mirror as a screen: a bot writes in it, over and over. */
function codeInMirror(g: Surface, t: number): void {
  fill(g, [130, 34, 40, 52], "#101b26");
  let left = (t * 34) % 200;
  CODE.forEach(([length, color], i) => {
    const width = clamp(left, 0, length);
    left -= length;
    if (width === 0) return;
    fill(g, [134 + (i % 3) * 3, 39 + i * 5, Math.ceil(width), 2], color);
  });
}

const CARD_COLORS = ["#e3ad55", "#6aa7f5", "#63c58e"];
/** How long a card stays on the board before it is done, in seconds. */
const CARD_SECONDS = 3;

/** Tasks over the hat shelf: one after the other is carried across to done. */
function taskBoard(g: Surface, t: number): void {
  fill(g, [32, 24, 72, 50], "#9b6a45");
  fill(g, [34, 26, 68, 46], "#d8c39a");
  fill(g, [67, 28, 1, 42], "#9b6a45");
  const done = Math.floor(t / CARD_SECONDS) % (CARD_COLORS.length + 1);
  const moved = easeOut((t % CARD_SECONDS) / 0.8);
  CARD_COLORS.forEach((color, i) => {
    let across = i < done ? 1 : 0;
    if (i === done - 1) across = moved;
    const x = 38 + across * 34;
    const y = 30 + i * 14;
    fill(g, [x, y, 26, 11], "#fffdf2");
    fill(g, [x, y, 26, 2], color);
    fill(g, [x + 3, y + 5, 14, 1], "#6b7a80");
    if (across === 1) fill(g, [x + 19, y + 5, 4, 4], "#3fae74");
    else fill(g, [x + 3, y + 8, 9, 1], "#6b7a80");
  });
}

const VOICE_COLORS = { bot: "#ffd98a", you: "#9eebf2" } as const;

const isInCall = (t: number): boolean => t >= CALL_STARTS && t < CALL_ENDS;

/** It rings, is picked up, shows who speaks, and is put down. */
function telephone(g: Surface, t: number): void {
  const inCall = isInCall(t);
  const rings = t > 0 && t < CALL_STARTS && Math.floor(t * 12) % 2 === 1;
  let up = rings ? 2 : 0;
  if (inCall) up = Math.round(14 * easeOut((t - CALL_STARTS) / 0.3));
  fill(g, [118, 50 - up, 64, 6], "#d9685c");
  fill(g, [118, 50 - up, 64, 1], "#f5a79b");
  fill(g, [116, 52 - up, 14, 9], "#c4463c");
  fill(g, [170, 52 - up, 14, 9], "#c4463c");
  if (!inCall) return;
  const speaker = CALL.find(
    ({ how, at, lasts }) => how === "spoken" && t >= at && t < at + lasts,
  )?.by;
  const loud = speaker === undefined ? 1 : 9;
  for (let i = 0; i < 13; i++) {
    const wave = Math.abs(Math.sin(t * 6 + i * 1.7) * Math.sin(t * 2.3 + i));
    const high = 2 + Math.round(loud * wave);
    fill(
      g,
      [124 + i * 4, 22 - Math.floor(high / 2), 2, high],
      VOICE_COLORS[speaker ?? "you"],
    );
  }
}

/** At the ear of the bot that takes the call. */
function receiverInTheBooth(g: Surface): void {
  fill(g, [63, 80, 3, 14], "#c4463c");
  fill(g, [60, 79, 5, 4], "#d9685c");
  fill(g, [60, 91, 5, 4], "#d9685c");
}

/** What moves behind the residents of a floor, `t` seconds in. */
export function drawBehind(
  g: Surface,
  floor: number,
  room: {
    readonly furniture: HTMLCanvasElement;
    readonly caller: Caller;
    readonly opening: WhatsNewOpening;
    /** Off, it shows what version 1 had. */
    readonly lit: boolean;
    /** Whether Pixel's sandbox is asleep. */
    readonly asleep: boolean;
  },
  t: number,
): void {
  if (floor === FLOOR.bots) marquee(g, t);
  if (floor === FLOOR.bots && room.opening === "new") {
    taskBoard(g, t);
    codeInMirror(g, t);
  }
  if (floor === FLOOR.calls) telephone(g, t);
  if (floor === FLOOR.connectors) switchboard(g, t, room.caller);
  if (floor === FLOOR.environments) environmentRoom(g, room.furniture, t);
  if (floor === FLOOR.sandboxes) roofLights(g, t, room);
}

function conveyor(g: Surface, t: number): void {
  const travelled = t * 17;
  for (let k = -1; k < 7; k++) {
    const x = 14 + k * 44 + (travelled % 44);
    if (x < 12 || x > 258) continue;
    const done = x > 144;
    fill(g, [x, 62, 18, 16], done ? "#f6fbfb" : "#8d9aa0");
    fill(g, [x, 62, 18, 1], done ? "#fff" : "#b4c0c5");
    glyph(
      g,
      PULL_REQUEST,
      { x: x + 5, y: 66, scale: 1 },
      done ? PULL_REQUEST_COLOR : "#5d6a70",
    );
    if (!done) continue;
    fill(g, [x + 13, 59, 7, 7], "#3fae74");
    fill(g, [x + 15, 62, 1, 2], "#fff");
    fill(g, [x + 16, 63, 1, 1], "#fff");
    fill(g, [x + 17, 61, 1, 2], "#fff");
  }
  for (let x = 14; x < 274; x += 9) {
    fill(g, [x + (travelled % 9), 79, 4, 1], "#74838b");
  }
  const press = Math.max(0, Math.sin(t * 2.43)) * 6;
  fill(g, [122, 28, 44, 52], "#4e5d65");
  fill(g, [122, 28, 44, 2], "#93a6ad");
  fill(g, [126, 34, 36, 16], "#17262b");
  glyph(g, PULL_REQUEST, { x: 140, y: 38, scale: 1 }, PULL_REQUEST_COLOR);
  fill(g, [122, 78, 44, 10], "#3c494f");
  fill(g, [130, 52 + press, 28, 8], "#e8b23f");
  fill(g, [130, 52 + press, 28, 1], "#ffe08a");
  fill(g, [126, 60, 36, 18], "#0b1418");
  fill(g, [130, 54 + press, 28, 6], "#c9942c");
  const blink = Math.floor(t * 2.4) % 2 === 1;
  fill(g, [140, 24, 8, 4], blink ? "#ff7d5c" : "#7a2f22");
}

function sandboxClouds(g: Surface, t: number): void {
  SANDBOXES.forEach((x, i) => {
    const drift = Math.sin(t * 1.3 + i * 2) > 0 ? 1 : 0;
    fill(g, [x - 18, 102, 36, 1], "#0b1719");
    fill(g, [x - 18 + drift, 90, 11, 3], "#f2feff");
    fill(g, [x + 4 + drift, 89, 13, 4], "#f2feff");
    fill(g, [x - 21, 92, 41, 3], "#e6fcff");
    fill(g, [x - 24, 94, 48, 3], "#d9fbff");
    fill(g, [x - 21, 97, 43, 2], "#b9ecf4");
    fill(g, [x - 14, 99, 12, 1], "#8fd3de");
    fill(g, [x + 3, 99, 13, 1], "#8fd3de");
  });
}

/** What moves in front of the residents of a floor, `t` seconds in. */
export function drawInFront(g: Surface, floor: number, t: number): void {
  if (floor === FLOOR.calls && isInCall(t)) receiverInTheBooth(g);
  if (floor === FLOOR.factories) conveyor(g, t);
  if (floor === FLOOR.sandboxes) sandboxClouds(g, t);
}
