import { describe, expect, it } from "vitest";
import {
  chatMascot,
  MASCOT_AT_REST,
  mascotFills,
} from "@/lib/task-bots/mascot-mark";
import type { RgbaRaster } from "../png-rgba";
import {
  NOTIFICATION_PICTURE_SIZE,
  senderMarkRaster,
  withCornerBadge,
} from "../sender-mark-raster";

const SIZE = NOTIFICATION_PICTURE_SIZE;

function pixel(raster: RgbaRaster, x: number, y: number): number[] {
  const at = (y * raster.width + x) * 4;
  return [...raster.data.subarray(at, at + 4)];
}

/** CSS `hsl(h s% l%)` by the CSS Color spec's formula. */
function hslRgb(css: string): number[] {
  const match = /^hsl\(([\d.]+) ([\d.]+)% ([\d.]+)%\)$/.exec(css);
  if (match === null) throw new Error(`unexpected colour ${css}`);
  const h = Number(match[1]);
  const s = Number(match[2]) / 100;
  const l = Number(match[3]) / 100;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number): number => {
    const k = (n + h / 30) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)].map((v) => Math.round(v * 255));
}

const BOT_ID = "chat-bot-1";
const BOT_MARK = { kind: "bot", botChatId: BOT_ID, appearance: null } as const;

describe("senderMarkRaster for a bot", () => {
  it("paints each mascot cell as a 12 pixel square in its colour, centred, with nothing behind", () => {
    const fills = mascotFills(chatMascot(BOT_ID, null), MASCOT_AT_REST);
    const raster = senderMarkRaster(BOT_MARK, "#000000");
    expect([raster.width, raster.height]).toEqual([SIZE, SIZE]);
    const cell = 12;
    const offset = 4;
    expect(fills).toHaveLength(10);
    let painted = 0;
    for (const [row, line] of fills.entries()) {
      for (const [column, fill] of line.entries()) {
        const corners = [
          [0, 0],
          [cell - 1, 0],
          [0, cell - 1],
          [cell - 1, cell - 1],
        ];
        for (const [dx, dy] of corners) {
          const got = pixel(
            raster,
            offset + column * cell + dx,
            offset + row * cell + dy,
          );
          if (fill === null) {
            expect(got[3]).toBe(0);
          } else {
            painted += 1;
            const want = hslRgb(fill);
            expect(got[3]).toBe(255);
            for (const channel of [0, 1, 2]) {
              expect(
                Math.abs(got[channel] - want[channel]),
              ).toBeLessThanOrEqual(1);
            }
          }
        }
      }
    }
    expect(painted).toBeGreaterThan(0);
    expect(pixel(raster, 0, 0)[3]).toBe(0);
    expect(pixel(raster, SIZE - 1, SIZE - 1)[3]).toBe(0);
  });

  it("changes the pixels when the chat chose a shape and colour", () => {
    const own = senderMarkRaster(BOT_MARK, "#000000");
    const sun = {
      mark: { kind: "mascot", shape: "sun" },
      color: "#ff0000",
    } as const;
    const chosen = senderMarkRaster(
      { ...BOT_MARK, appearance: sun },
      "#000000",
    );
    expect(Buffer.from(chosen.data).equals(Buffer.from(own.data))).toBe(false);
    const chosenFills = mascotFills(chatMascot(BOT_ID, sun), MASCOT_AT_REST);
    const row = chosenFills.findIndex((line) => line.some((f) => f !== null));
    const column = chosenFills[row].findIndex((f) => f !== null);
    const want = hslRgb(chosenFills[row][column] ?? "");
    const got = pixel(chosen, 4 + column * 12, 4 + row * 12);
    for (const channel of [0, 1, 2]) {
      expect(Math.abs(got[channel] - want[channel])).toBeLessThanOrEqual(1);
    }
  });
});

it("paints a mascot in ink in the ink given, eyes left transparent", () => {
  const appearance = {
    mark: null,
    color: "currentColor",
    eyewear: "none",
    accessory: "none",
  };
  const raster = senderMarkRaster({ ...BOT_MARK, appearance }, "#123456");
  const fillsOf = (color: string) =>
    mascotFills(
      chatMascot(BOT_ID, { ...appearance, color }),
      MASCOT_AT_REST,
    ).flat();
  const inked = fillsOf("currentColor");

  for (const [at, fill] of inked.entries()) {
    const x = 4 + (at % 10) * 12;
    const got = pixel(raster, x, 4 + Math.floor(at / 10) * 12);
    expect(got).toEqual(fill === null ? [0, 0, 0, 0] : [0x12, 0x34, 0x56, 255]);
  }
  const open = (fills: (string | null)[]) => fills.filter((f) => f === null);
  expect(open(inked).length).toBeGreaterThan(open(fillsOf("#ff0000")).length);
});

describe("senderMarkRaster for the thread and worker marks", () => {
  const thread = senderMarkRaster({ kind: "thread" }, "#000000");
  const agent = senderMarkRaster({ kind: "agent" }, "#000000");

  it.each([
    ["thread", thread],
    ["agent", agent],
  ])("draws the %s mark in gray with smoothed edges", (_name, raster) => {
    expect([raster.width, raster.height]).toEqual([SIZE, SIZE]);
    let opaque = 0;
    let edge = 0;
    for (let i = 0; i < raster.data.length; i += 4) {
      const alpha = raster.data[i + 3];
      if (alpha === 0) continue;
      expect([...raster.data.subarray(i, i + 3)]).toEqual([142, 142, 147]);
      if (alpha === 255) opaque += 1;
      else edge += 1;
    }
    expect(opaque).toBeGreaterThan(0);
    expect(edge).toBeGreaterThan(0);
  });

  it("tells the two marks apart", () => {
    expect(Buffer.from(thread.data).equals(Buffer.from(agent.data))).toBe(
      false,
    );
  });
});

describe("withCornerBadge", () => {
  function solid(size: number, rgba: number[]): RgbaRaster {
    const data = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) data.set(rgba, i * 4);
    return { width: size, height: size, data };
  }

  it("lays an opaque badge flush on the lower right corner and leaves the rest alone", () => {
    const picture = solid(SIZE, [10, 20, 30, 255]);
    const out = withCornerBadge(picture, solid(44, [200, 100, 50, 255]));
    const edge = SIZE - 44;
    expect(pixel(out, edge, edge)).toEqual([200, 100, 50, 255]);
    expect(pixel(out, SIZE - 1, SIZE - 1)).toEqual([200, 100, 50, 255]);
    expect(pixel(out, edge - 1, SIZE - 1)).toEqual([10, 20, 30, 255]);
    expect(pixel(out, SIZE - 1, edge - 1)).toEqual([10, 20, 30, 255]);
    expect(pixel(out, 0, 0)).toEqual([10, 20, 30, 255]);
    // The input picture is not modified.
    expect(pixel(picture, SIZE - 1, SIZE - 1)).toEqual([10, 20, 30, 255]);
  });

  it("blends a translucent badge over the picture by alpha-over", () => {
    const over = withCornerBadge(
      solid(SIZE, [0, 0, 0, 255]),
      solid(44, [200, 100, 50, 128]),
    );
    const [r, g, b, a] = pixel(over, SIZE - 1, SIZE - 1);
    expect(a).toBe(255);
    expect(r).toBeCloseTo(100, -1);
    expect(g).toBeCloseTo(50, -1);
    expect(b).toBeCloseTo(25, -1);

    const onEmpty = withCornerBadge(
      solid(SIZE, [0, 0, 0, 0]),
      solid(44, [200, 100, 50, 128]),
    );
    expect(pixel(onEmpty, SIZE - 1, SIZE - 1)).toEqual([200, 100, 50, 128]);
  });

  it("leaves the picture untouched where the badge is transparent", () => {
    const picture = solid(SIZE, [10, 20, 30, 255]);
    const out = withCornerBadge(picture, solid(44, [200, 100, 50, 0]));
    expect(Buffer.from(out.data).equals(Buffer.from(picture.data))).toBe(true);
  });
});
