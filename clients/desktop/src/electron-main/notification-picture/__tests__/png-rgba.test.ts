import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { decodePng, encodePng } from "../png-rgba";

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) {
      crc = (crc & 1) === 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A PNG of `scanlines` (each with its leading filter byte), built by hand. */
function handPng(
  width: number,
  height: number,
  colorType: number,
  scanlines: number[][],
  bitDepth: number,
): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = bitDepth;
  header[9] = colorType;
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from(scanlines.flat()))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("encodePng and decodePng", () => {
  it("round-trips an RGBA raster exactly", () => {
    const data = new Uint8Array(5 * 3 * 4);
    for (let i = 0; i < data.length; i++) data[i] = (i * 37 + 11) & 0xff;

    const decoded = decodePng(encodePng({ width: 5, height: 3, data }));

    expect(decoded.width).toBe(5);
    expect(decoded.height).toBe(3);
    expect([...decoded.data]).toEqual([...data]);
  });
});

describe("decodePng", () => {
  // Pixels of the 3x2 image every case below encodes, as RGB.
  const rows = [
    [10, 20, 30, 40, 50, 60, 70, 80, 90],
    [15, 25, 35, 45, 65, 55, 100, 5, 200],
  ];
  const expectedRgba = rows.flatMap((row) => {
    const out: number[] = [];
    for (let i = 0; i < 9; i += 3)
      out.push(row[i], row[i + 1], row[i + 2], 255);
    return out;
  });

  it("reads an RGB PNG, giving every pixel full alpha", () => {
    const png = handPng(
      3,
      2,
      2,
      rows.map((row) => [0, ...row]),
      8,
    );

    expect([...decodePng(png).data]).toEqual(expectedRgba);
  });

  it("undoes the sub, up, average and Paeth row filters", () => {
    const [first, second] = rows;
    const channels = 3;
    const sub = (row: number[]) =>
      row.map((v, i) => (v - (i >= channels ? row[i - channels] : 0)) & 0xff);
    const up = (row: number[], prev: number[]) =>
      row.map((v, i) => (v - prev[i]) & 0xff);
    const average = (row: number[], prev: number[]) =>
      row.map(
        (v, i) =>
          (v - (((i >= channels ? row[i - channels] : 0) + prev[i]) >> 1)) &
          0xff,
      );
    const paethPredictor = (a: number, b: number, c: number) => {
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      if (pa <= pb && pa <= pc) return a;
      return pb <= pc ? b : c;
    };
    const paeth = (row: number[], prev: number[]) =>
      row.map((v, i) => {
        const a = i >= channels ? row[i - channels] : 0;
        const c = i >= channels ? prev[i - channels] : 0;
        return (v - paethPredictor(a, prev[i], c)) & 0xff;
      });
    const zeros = [0, 0, 0, 0, 0, 0, 0, 0, 0];

    const cases: Array<[string, number[][]]> = [
      [
        "sub",
        [
          [1, ...sub(first)],
          [1, ...sub(second)],
        ],
      ],
      [
        "up",
        [
          [2, ...up(first, zeros)],
          [2, ...up(second, first)],
        ],
      ],
      [
        "average",
        [
          [3, ...average(first, zeros)],
          [3, ...average(second, first)],
        ],
      ],
      [
        "paeth",
        [
          [4, ...paeth(first, zeros)],
          [4, ...paeth(second, first)],
        ],
      ],
    ];
    for (const [, scanlines] of cases) {
      expect([...decodePng(handPng(3, 2, 2, scanlines, 8)).data]).toEqual(
        expectedRgba,
      );
    }
  });

  it("rejects bytes that are not a PNG", () => {
    expect(() => decodePng(Buffer.from("GIF89a-not-a-png-at-all"))).toThrow(
      "not a PNG",
    );
  });

  it("rejects a PNG that is not 8-bit RGB or RGBA", () => {
    expect(() => decodePng(handPng(1, 1, 0, [[0, 7]], 8))).toThrow(
      "unsupported PNG: not RGBA or RGB",
    );
    expect(() => decodePng(handPng(1, 1, 6, [[0, 1, 2, 3, 4]], 16))).toThrow(
      "unsupported PNG",
    );
  });
});
