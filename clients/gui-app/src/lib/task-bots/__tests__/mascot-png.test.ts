import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  MASCOT_ACCESSORIES,
  MASCOT_AT_REST,
  MASCOT_EYEWEAR,
  MASCOT_SHAPES,
  chatMascot,
  mascotFills,
  savedChatAppearance,
  type MascotLook,
} from "@/lib/task-bots/mascot-mark";
import { mascotPng } from "@/lib/task-bots/mascot-png";

const SIDE = 512;
const CELL = 48;
const MARGIN = 16;
/** A row: its filter byte, then two pixels to a byte. */
const STRIDE = SIDE / 2 + 1;

function lookOfColor(hex: string): MascotLook {
  return chatMascot("png-test-bot", {
    ...savedChatAppearance("png-test-bot", null),
    color: hex,
  });
}

/** A look whose every colour is `#rrggbb`, which the app's own ramps never are. */
const HEX_LOOK: MascotLook = {
  shape: "blob",
  ramp: {
    hue: 0,
    tones: ["#102030", "#304050", "#506070", "#708090", "#90a0b0"],
    eye: "#112233",
    white: "#f0f1f2",
    lens: "#0a0b0c",
  },
  eyewear: "none",
  accessory: "none",
};

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

interface Chunk {
  readonly type: string;
  readonly data: Uint8Array;
  readonly crc: number;
  /** The CRC over the type and data, as it should be. */
  readonly expectedCrc: number;
}

function chunksOf(png: Uint8Array): Chunk[] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunks: Chunk[] = [];
  let at = 8;
  while (at < png.length) {
    const length = view.getUint32(at);
    const typed = png.subarray(at + 4, at + 8 + length);
    chunks.push({
      type: new TextDecoder().decode(png.subarray(at + 4, at + 8)),
      data: png.subarray(at + 8, at + 8 + length),
      crc: view.getUint32(at + 8 + length),
      expectedCrc: crc32(typed),
    });
    at += 12 + length;
  }
  return chunks;
}

function chunkNamed(png: Uint8Array, type: string): Chunk {
  const found = chunksOf(png).find((chunk) => chunk.type === type);
  if (found === undefined) throw new Error(`no ${type} chunk`);
  return found;
}

/** The picture's palette indexes, row by row. */
function indexesOf(png: Uint8Array): Uint8Array {
  const raw = inflateSync(chunkNamed(png, "IDAT").data);
  const rows = new Uint8Array(SIDE * SIDE);
  for (let y = 0; y < SIDE; y += 1) {
    for (let x = 0; x < SIDE; x += 1) {
      const pair = raw[y * STRIDE + 1 + Math.floor(x / 2)];
      rows[y * SIDE + x] = x % 2 === 0 ? pair >> 4 : pair & 15;
    }
  }
  return rows;
}

function paletteColour(png: Uint8Array, index: number): number[] {
  const palette = chunkNamed(png, "PLTE").data;
  return [...palette.subarray(index * 3, index * 3 + 3)];
}

/** `#rrggbb` as its channels. */
function channelsOfHex(hex: string): number[] {
  return [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
}

/** `hsl(h s% l%)` as its channels, by the hue-sector method. */
function channelsOfHsl(fill: string): number[] {
  const parts = /^hsl\((\d+) (\d+)% (\d+)%\)$/.exec(fill);
  if (parts === null) throw new Error(`not hsl: ${fill}`);
  const hue = Number(parts[1]) / 60;
  const saturation = Number(parts[2]) / 100;
  const lightness = Number(parts[3]) / 100;
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const second = chroma * (1 - Math.abs((hue % 2) - 1));
  const sector = Math.floor(hue) % 6;
  const [r, g, b] = [
    [chroma, second, 0],
    [second, chroma, 0],
    [0, chroma, second],
    [0, second, chroma],
    [second, 0, chroma],
    [chroma, 0, second],
  ][sector];
  const m = lightness - chroma / 2;
  return [r, g, b].map((channel) => Math.round((channel + m) * 255));
}

/** The picture's index at the middle of a grid cell. */
function centreIndex(png: Uint8Array, cellX: number, cellY: number): number {
  const x = MARGIN + cellX * CELL + CELL / 2;
  const y = MARGIN + cellY * CELL + CELL / 2;
  return indexesOf(png)[y * SIDE + x];
}

/** The first filled cell of a look's grid, with its fill. */
function firstFilled(look: MascotLook, wanted: RegExp) {
  const fills = mascotFills(look, MASCOT_AT_REST);
  for (const [cellY, row] of fills.entries()) {
    for (const [cellX, fill] of row.entries()) {
      if (fill !== null && wanted.test(fill)) return { cellX, cellY, fill };
    }
  }
  throw new Error(`no cell filled ${String(wanted)}`);
}

const BLUE = lookOfColor("#6aa7f5");

describe("mascotPng", () => {
  it("is a 512 by 512 indexed PNG of 4-bit colour", () => {
    const png = mascotPng(BLUE);

    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const header = chunkNamed(png, "IHDR").data;
    const view = new DataView(header.buffer, header.byteOffset);
    expect(view.getUint32(0)).toBe(SIDE);
    expect(view.getUint32(4)).toBe(SIDE);
    expect(header[8]).toBe(4);
    expect(header[9]).toBe(3);
    expect(chunksOf(png).map((chunk) => chunk.type)).toEqual([
      "IHDR",
      "PLTE",
      "tRNS",
      "IDAT",
      "IEND",
    ]);
    expect([...chunkNamed(png, "tRNS").data]).toEqual([0]);
  });

  it("carries a valid checksum on every chunk", () => {
    for (const chunk of chunksOf(mascotPng(BLUE))) {
      expect(chunk.crc, chunk.type).toBe(chunk.expectedCrc);
    }
  });

  it("holds one filter byte and 512 indexes for each of the 512 rows", () => {
    const raw = inflateSync(chunkNamed(mascotPng(BLUE), "IDAT").data);

    expect(raw.length).toBe(SIDE * STRIDE);
    for (let y = 0; y < SIDE; y += 1) expect(raw[y * STRIDE]).toBe(0);
  });

  it("is clear in the margin and colours a filled cell from the palette", () => {
    const png = mascotPng(BLUE);
    const indexes = indexesOf(png);
    const { cellX, cellY, fill } = firstFilled(BLUE, /^hsl\(/);

    expect(indexes[0]).toBe(0);
    expect(indexes[SIDE * SIDE - 1]).toBe(0);
    const index = centreIndex(png, cellX, cellY);
    expect(index).toBeGreaterThan(0);
    const wanted = channelsOfHsl(fill);
    paletteColour(png, index).forEach((channel, at) => {
      expect(Math.abs(channel - wanted[at])).toBeLessThanOrEqual(1);
    });
  });

  it("draws every cell of the grid in its own fill, from edge to edge", () => {
    const png = mascotPng(HEX_LOOK);
    const indexes = indexesOf(png);

    for (const [cellY, row] of mascotFills(
      HEX_LOOK,
      MASCOT_AT_REST,
    ).entries()) {
      for (const [cellX, fill] of row.entries()) {
        const left = MARGIN + cellX * CELL;
        const top = MARGIN + cellY * CELL;
        const wanted = fill === null ? [0, 0, 0] : channelsOfHex(fill);
        for (const at of [
          top * SIDE + left,
          (top + CELL - 1) * SIDE + left + CELL - 1,
        ]) {
          expect(indexes[at] === 0).toBe(fill === null);
          expect(paletteColour(png, indexes[at])).toEqual(wanted);
        }
      }
    }
  });

  it("draws every look the app offers in the colours four bits can name", () => {
    for (const shape of MASCOT_SHAPES) {
      for (const eyewear of MASCOT_EYEWEAR) {
        for (const accessory of MASCOT_ACCESSORIES) {
          expect(() =>
            mascotPng({ ...HEX_LOOK, shape, eyewear, accessory }),
          ).not.toThrow();
        }
      }
    }
  });

  it("reads a #rrggbb fill exactly", () => {
    const png = mascotPng(HEX_LOOK);
    const { cellX, cellY, fill } = firstFilled(HEX_LOOK, /^#/);

    expect(paletteColour(png, centreIndex(png, cellX, cellY))).toEqual(
      channelsOfHex(fill),
    );
  });

  it("gives the same bytes for the same look, and other bytes for another colour", () => {
    expect(mascotPng(lookOfColor("#6aa7f5"))).toEqual(mascotPng(BLUE));
    expect(mascotPng(lookOfColor("#e3ad55"))).not.toEqual(mascotPng(BLUE));
  });

  it("stays well under the size a server takes", () => {
    expect(mascotPng(BLUE).length).toBeLessThan(262_144);
  });
});
