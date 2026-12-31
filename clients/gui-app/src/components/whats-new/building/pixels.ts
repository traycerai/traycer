import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import {
  chatMascot,
  mascotFills,
  type MascotExpression,
} from "@/lib/task-bots/mascot-mark";

export type Surface = CanvasRenderingContext2D;

/** A drawing surface off the page. */
export function surfaceOf(width: number, height: number): Surface {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("This window cannot draw a canvas.");
  return context;
}

export type Box = readonly [
  x: number,
  y: number,
  width: number,
  height: number,
];

export function fill(
  g: Surface,
  [x, y, width, height]: Box,
  color: string,
): void {
  g.fillStyle = color;
  g.fillRect(Math.round(x), Math.round(y), width, height);
}

/** Numbers that look random and are the same on every start. */
export function repeatableRandom(seed: number): () => number {
  let value = seed;
  return () => {
    value = (value * 16807) % 2147483647;
    return value / 2147483647;
  };
}

export const clamp = (value: number, low: number, high: number): number =>
  Math.min(Math.max(value, low), high);

export const easeOut = (progress: number): number =>
  1 - Math.pow(1 - clamp(progress, 0, 1), 3);

/** Draws `rows` of `#` cells, each `scale` pixels wide. */
export function glyph(
  g: Surface,
  rows: readonly string[],
  place: { readonly x: number; readonly y: number; readonly scale: number },
  color: string,
): void {
  rows.forEach((row, j) => {
    Array.from(row).forEach((cell, i) => {
      if (cell !== "#") return;
      fill(
        g,
        [
          place.x + i * place.scale,
          place.y + j * place.scale,
          place.scale,
          place.scale,
        ],
        color,
      );
    });
  });
}

/** A mascot's side, in cells. */
export const MASCOT_CELLS = 10;

const WORKING_BEATS = 4;

/** A look with every part named, so no part comes from a chat id. */
export function mascotLook(
  shape: string,
  color: string,
  accessory: string,
  eyewear: string,
): ChatAppearance {
  return { mark: { kind: "mascot", shape }, color, eyewear, accessory };
}

/** The app's own mascot art, drawn once per look and pose. */
export function createMascots(): (
  look: ChatAppearance,
  expression: MascotExpression,
  beat: number,
) => HTMLCanvasElement {
  const drawn = new Map<string, HTMLCanvasElement>();
  return (look, expression, beat) => {
    const step = expression === "working" ? beat % WORKING_BEATS : 0;
    const key = [
      look.mark?.shape,
      look.color,
      look.accessory,
      look.eyewear,
      expression,
      step,
    ].join();
    const known = drawn.get(key);
    if (known !== undefined) return known;
    const g = surfaceOf(MASCOT_CELLS, MASCOT_CELLS);
    mascotFills(chatMascot("whats-new", look), {
      expression,
      beat: step,
    }).forEach((row, y) => {
      row.forEach((color, x) => {
        if (color !== null) fill(g, [x, y, 1, 1], color);
      });
    });
    drawn.set(key, g.canvas);
    return g.canvas;
  };
}
