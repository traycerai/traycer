import { fill, surfaceOf, type Surface } from "./pixels";
import { FLOOR_COUNT } from "./rooms";

export const FLOOR_HEIGHT = 112;
export const SKY_HEIGHT = 150;
/** Where the rooms start in the world's own picture. */
export const LEFT = 150;
export const WORLD_WIDTH = 560;
export const WORLD_HEIGHT = 880;

export const floorTop = (floor: number): number =>
  SKY_HEIGHT + (FLOOR_COUNT - 1 - floor) * FLOOR_HEIGHT;
/** Where feet stand on a floor. */
export const floorLevel = (floor: number): number => floorTop(floor) + 104;
export const groundLevel = (): number => floorTop(0) + FLOOR_HEIGHT;

/** The building without its rooms: walls, lift shaft, street and sign frame. */
export function drawShell(): Surface {
  const g = surfaceOf(WORLD_WIDTH, WORLD_HEIGHT);
  g.translate(LEFT, 0);

  const bottom = groundLevel(),
    face = "#2a3b41",
    hi = "#4b626a",
    lo = "#18252a";
  for (let f = 0; f < FLOOR_COUNT; f++) {
    const y = floorTop(f);
    if (f < 5) {
      fill(g, [-56, y, 8, FLOOR_HEIGHT], face);
      fill(g, [-56, y, 1, FLOOR_HEIGHT], hi);
      fill(g, [-49, y, 1, FLOOR_HEIGHT], lo);
      fill(g, [-4, y, 4, FLOOR_HEIGHT], face);
      fill(g, [280, y, 8, FLOOR_HEIGHT], face);
      fill(g, [287, y, 1, FLOOR_HEIGHT], lo);
      for (let b = 4; b < FLOOR_HEIGHT; b += 10) {
        fill(g, [-55, y + b, 6, 1], lo);
        fill(g, [281, y + b, 6, 1], lo);
      }
    } else {
      fill(g, [-56, y + 44, 56, 68], face);
      fill(g, [-58, y + 40, 60, 5], hi);
      fill(g, [-58, y + 45, 60, 1], lo);
    }
    const sy = f < 5 ? y : y + 50;
    fill(g, [-48, sy, 44, y + FLOOR_HEIGHT - sy], "#0c1518");
    fill(g, [-46, sy, 1, y + FLOOR_HEIGHT - sy], "#1d2c31");
    fill(g, [-7, sy, 1, y + FLOOR_HEIGHT - sy], "#1d2c31");
    fill(g, [-56, y + 104, 344, 8], face);
    fill(g, [-56, y + 104, 344, 1], hi);
    fill(g, [-56, y + 111, 344, 1], lo);
    fill(g, [-48, y + 104, 44, 8], "#0c1518");
  }
  fill(g, [-LEFT, bottom, WORLD_WIDTH, 4], "#5a6a6e");
  fill(g, [-LEFT, bottom, WORLD_WIDTH, 1], "#8ba0a5");
  fill(g, [-LEFT, bottom + 4, WORLD_WIDTH, 60], "#141d20");
  fill(g, [330, bottom - 72, 2, 72], "#33434a");
  fill(g, [322, bottom - 74, 18, 2], "#33434a");
  fill(g, [321, bottom - 72, 6, 3], "#ffe2a3");
  fill(g, [-96, bottom - 34, 4, 34], "#4b3426");
  fill(g, [-112, bottom - 62, 36, 26], "#1f5a49");
  fill(g, [-106, bottom - 72, 24, 14], "#2a7560");
  fill(g, [-108, bottom - 58, 14, 8], "#2f8a70");
  return g;
}

/** What the roof sign stands on, from the first room's left wall. */
export function drawScaffold(g: Surface): void {
  for (const x of [112, 246]) fill(g, [x, SKY_HEIGHT - 22, 3, 112], "#22323a");
  fill(g, [112, SKY_HEIGHT - 24, 137, 2], "#2c3f47");
  fill(g, [112, SKY_HEIGHT + 20, 137, 2], "#22323a");
}
