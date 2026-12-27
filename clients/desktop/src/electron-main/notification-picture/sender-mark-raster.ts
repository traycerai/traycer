import type { NotificationSenderMark } from "@traycer-clients/shared/notifications/feed-delivery";
import {
  chatMascot,
  inkedMascot,
  MASCOT_AT_REST,
  mascotFills,
} from "@/lib/task-bots/mascot-mark";
import type { RgbaRaster } from "./png-rgba";

/**
 * A system notification's picture side, in pixels: enough for the largest
 * slot a desktop gives it (Windows' 48 DIP logo at 250%, a 64 pt macOS
 * thumbnail at 2x) and a whole multiple of the mascot's cells.
 */
export const NOTIFICATION_PICTURE_SIZE = 128;

/**
 * The thread and worker marks' ink. The app cannot know the colour behind a
 * system notification, so one mid gray that reads on a light and a dark one.
 */
const GLYPH_INK: readonly [number, number, number] = [142, 142, 147];

/**
 * The thread mark and the worker mark as the app draws them (lucide's
 * `messages-square` and `bot-message-square`, 24 units, a 2-unit stroke with
 * round caps and joins), path for path.
 */
const THREAD_GLYPH: readonly string[] = [
  "M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z",
  "M20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1",
];
const WORKER_GLYPH: readonly string[] = [
  "M12 6V2H8",
  "M15 11v2",
  "M2 12h2",
  "M20 12h2",
  "M20 16a2 2 0 0 1-2 2H8.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 4 20.286V8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z",
  "M9 11v2",
];
const GLYPH_VIEWBOX = 24;
const GLYPH_STROKE = 2;
/** Samples per pixel side when a glyph's edge is smoothed. */
const SUPERSAMPLE = 4;
/** The longest step an arc is cut into, in radians. */
const ARC_STEP = Math.PI / 24;

/**
 * The picture a system notification about a chat with `mark` shows, `ink` the
 * `#rrggbb` a mascot drawn in ink takes.
 */
export function senderMarkRaster(
  mark: NotificationSenderMark,
  ink: string,
): RgbaRaster {
  switch (mark.kind) {
    case "bot":
      return mascotRaster(
        mascotFills(
          inkedMascot(chatMascot(mark.botChatId, mark.appearance), ink),
          MASCOT_AT_REST,
        ),
      );
    case "thread":
      return glyphRaster(THREAD_GLYPH);
    case "agent":
      return glyphRaster(WORKER_GLYPH);
  }
}

function emptyRaster(): RgbaRaster {
  const size = NOTIFICATION_PICTURE_SIZE;
  return { width: size, height: size, data: new Uint8Array(size * size * 4) };
}

/** The mascot's cells as whole-pixel squares, centred, nothing behind. */
function mascotRaster(
  fills: ReadonlyArray<ReadonlyArray<string | null>>,
): RgbaRaster {
  const raster = emptyRaster();
  const size = NOTIFICATION_PICTURE_SIZE;
  const cell = Math.floor(size / fills.length);
  const offset = Math.floor((size - cell * fills.length) / 2);
  for (const [row, line] of fills.entries()) {
    for (const [column, fill] of line.entries()) {
      if (fill === null) continue;
      const [r, g, b] = cssColorRgb(fill);
      for (let y = 0; y < cell; y++) {
        for (let x = 0; x < cell; x++) {
          const at =
            ((offset + row * cell + y) * size + offset + column * cell + x) * 4;
          raster.data.set([r, g, b, 255], at);
        }
      }
    }
  }
  return raster;
}

/** `#rrggbb` or `hsl(h s% l%)`, the two forms a mascot's fills take. */
function cssColorRgb(color: string): readonly [number, number, number] {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (hex !== null) {
    return [
      Number.parseInt(hex[1], 16),
      Number.parseInt(hex[2], 16),
      Number.parseInt(hex[3], 16),
    ];
  }
  const hsl = /^hsl\((\d+(?:\.\d+)?) (\d+(?:\.\d+)?)% (\d+(?:\.\d+)?)%\)$/.exec(
    color,
  );
  if (hsl === null) throw new Error(`unsupported colour ${color}`);
  const hue = Number(hsl[1]) / 360;
  const saturation = Number(hsl[2]) / 100;
  const lightness = Number(hsl[3]) / 100;
  const q =
    lightness < 0.5
      ? lightness * (1 + saturation)
      : lightness + saturation - lightness * saturation;
  const p = 2 * lightness - q;
  const channel = (offset: number): number => {
    let t = hue + offset;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    let value: number;
    if (t < 1 / 6) value = p + (q - p) * 6 * t;
    else if (t < 1 / 2) value = q;
    else if (t < 2 / 3) value = p + (q - p) * (2 / 3 - t) * 6;
    else value = p;
    return Math.round(value * 255);
  };
  return [channel(1 / 3), channel(0), channel(-1 / 3)];
}

type Point = readonly [number, number];

/** A glyph's strokes, every path's subpaths as polylines, smoothed. */
function glyphRaster(paths: readonly string[]): RgbaRaster {
  const size = NOTIFICATION_PICTURE_SIZE;
  const samples = size * SUPERSAMPLE;
  const scale = samples / GLYPH_VIEWBOX;
  const half = (GLYPH_STROKE / 2) * scale;
  const inked = new Uint8Array(samples * samples);
  for (const polyline of paths.flatMap(pathPolylines)) {
    const points = polyline.map(([x, y]): Point => [x * scale, y * scale]);
    for (let i = 0; i < points.length; i++) {
      // A lone point still inks a round dot, as a round cap does.
      inkSegment(inked, samples, points[i], points[i + 1] ?? points[i], half);
    }
  }
  const raster = emptyRaster();
  const [r, g, b] = GLYPH_INK;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let covered = 0;
      for (let sy = 0; sy < SUPERSAMPLE; sy++) {
        for (let sx = 0; sx < SUPERSAMPLE; sx++) {
          covered +=
            inked[(y * SUPERSAMPLE + sy) * samples + x * SUPERSAMPLE + sx];
        }
      }
      if (covered === 0) continue;
      const alpha = Math.round((covered / (SUPERSAMPLE * SUPERSAMPLE)) * 255);
      raster.data.set([r, g, b, alpha], (y * size + x) * 4);
    }
  }
  return raster;
}

/** Inks every sample within `half` of the segment from `a` to `b`. */
function inkSegment(
  inked: Uint8Array,
  samples: number,
  a: Point,
  b: Point,
  half: number,
): void {
  const [ax, ay] = a;
  const [bx, by] = b;
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const left = Math.max(0, Math.floor(Math.min(ax, bx) - half));
  const right = Math.min(samples - 1, Math.ceil(Math.max(ax, bx) + half));
  const top = Math.max(0, Math.floor(Math.min(ay, by) - half));
  const bottom = Math.min(samples - 1, Math.ceil(Math.max(ay, by) + half));
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const along =
        lengthSquared === 0
          ? 0
          : Math.min(
              1,
              Math.max(0, ((px - ax) * dx + (py - ay) * dy) / lengthSquared),
            );
      const ex = px - (ax + along * dx);
      const ey = py - (ay + along * dy);
      if (ex * ex + ey * ey <= half * half) inked[y * samples + x] = 1;
    }
  }
}

const PATH_TOKEN = /[MmLlHhVvAaZz]|-?(?:\d+\.?\d*|\.\d+)/g;

/**
 * An SVG path's subpaths as polylines, its arcs cut into short steps. Reads
 * the commands lucide's glyphs use (M, L, H, V, A, Z, each absolute or
 * relative), with a command's letter repeated when only numbers follow.
 */
function pathPolylines(path: string): Point[][] {
  const tokens = path.match(PATH_TOKEN) ?? [];
  const polylines: Point[][] = [];
  let current: Point[] = [];
  let at: Point = [0, 0];
  let start: Point = [0, 0];
  let command = "";
  let index = 0;
  const number = (): number => {
    const token = tokens[index];
    index += 1;
    if (token === undefined || /^[A-Za-z]$/.test(token)) {
      throw new Error(`malformed path ${path}`);
    }
    return Number(token);
  };
  const lineTo = (next: Point): void => {
    if (current.length === 0) current.push(at);
    current.push(next);
    at = next;
  };
  while (index < tokens.length) {
    const token = tokens[index];
    if (/^[A-Za-z]$/.test(token)) {
      command = token;
      index += 1;
    }
    const relative = command === command.toLowerCase();
    const [ox, oy] = relative ? at : [0, 0];
    switch (command.toUpperCase()) {
      case "M": {
        if (current.length > 0) polylines.push(current);
        at = [ox + number(), oy + number()];
        start = at;
        current = [at];
        // Pairs after a move are lines.
        command = relative ? "l" : "L";
        break;
      }
      case "L":
        lineTo([ox + number(), oy + number()]);
        break;
      case "H":
        lineTo([(relative ? at[0] : 0) + number(), at[1]]);
        break;
      case "V":
        lineTo([at[0], (relative ? at[1] : 0) + number()]);
        break;
      case "A": {
        const rx = number();
        const ry = number();
        const rotation = number();
        const largeArc = number() !== 0;
        const sweep = number() !== 0;
        const end: Point = [ox + number(), oy + number()];
        if (current.length === 0) current.push(at);
        for (const point of arcPoints(
          at,
          end,
          rx,
          ry,
          rotation,
          largeArc,
          sweep,
        )) {
          current.push(point);
        }
        at = end;
        break;
      }
      case "Z":
        lineTo(start);
        polylines.push(current);
        current = [];
        break;
      default:
        throw new Error(`unsupported path command ${command}`);
    }
  }
  if (current.length > 0) polylines.push(current);
  return polylines;
}

/**
 * The points along an SVG arc from `from` to `to`, `to` last, by the SVG
 * spec's endpoint-to-centre conversion.
 */
function arcPoints(
  from: Point,
  to: Point,
  rxIn: number,
  ryIn: number,
  rotationDegrees: number,
  largeArc: boolean,
  sweep: boolean,
): Point[] {
  const [x1, y1] = from;
  const [x2, y2] = to;
  if ((x1 === x2 && y1 === y2) || rxIn === 0 || ryIn === 0) return [to];
  const phi = (rotationDegrees * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const hx = (x1 - x2) / 2;
  const hy = (y1 - y2) / 2;
  const x1p = cos * hx + sin * hy;
  const y1p = -sin * hx + cos * hy;
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  const grow = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (grow > 1) {
    rx *= Math.sqrt(grow);
    ry *= Math.sqrt(grow);
  }
  const numerator =
    rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const denominator = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const factor =
    (largeArc === sweep ? -1 : 1) *
    Math.sqrt(Math.max(0, numerator / denominator));
  const cxp = (factor * rx * y1p) / ry;
  const cyp = (-factor * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number): number =>
    Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const theta = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let delta = angle(
    (x1p - cxp) / rx,
    (y1p - cyp) / ry,
    (-x1p - cxp) / rx,
    (-y1p - cyp) / ry,
  );
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  const steps = Math.max(1, Math.ceil(Math.abs(delta) / ARC_STEP));
  const points: Point[] = [];
  for (let step = 1; step < steps; step++) {
    const t = theta + (delta * step) / steps;
    const ex = rx * Math.cos(t);
    const ey = ry * Math.sin(t);
    points.push([cx + cos * ex - sin * ey, cy + sin * ex + cos * ey]);
  }
  points.push(to);
  return points;
}

/**
 * `picture` with `badge` laid over its lower right corner, flush to both
 * edges: the app's own icon on a sender's picture, as a platform that
 * composes the two draws it.
 */
export function withCornerBadge(
  picture: RgbaRaster,
  badge: RgbaRaster,
): RgbaRaster {
  const data = new Uint8Array(picture.data);
  const left = picture.width - badge.width;
  const top = picture.height - badge.height;
  for (let y = 0; y < badge.height; y++) {
    for (let x = 0; x < badge.width; x++) {
      const px = left + x;
      const py = top + y;
      if (px < 0 || py < 0) continue;
      const from = (y * badge.width + x) * 4;
      const to = (py * picture.width + px) * 4;
      const alpha = badge.data[from + 3] / 255;
      if (alpha === 0) continue;
      const below = data[to + 3] / 255;
      const out = alpha + below * (1 - alpha);
      for (let channel = 0; channel < 3; channel++) {
        data[to + channel] = Math.round(
          (badge.data[from + channel] * alpha +
            data[to + channel] * below * (1 - alpha)) /
            out,
        );
      }
      data[to + 3] = Math.round(out * 255);
    }
  }
  return { width: picture.width, height: picture.height, data };
}
