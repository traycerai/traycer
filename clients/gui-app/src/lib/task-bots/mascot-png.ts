import {
  MASCOT_AT_REST,
  mascotFills,
  type MascotLook,
} from "@/lib/task-bots/mascot-mark";

/** The picture's side in pixels: the mascot's grid, each cell a whole square. */
export const MASCOT_PNG_SIDE = 512;
const CELL = 48;
/** All that four bits can name beside the clear ground. */
const MAX_COLORS = 15;

/**
 * The bot's mascot as a PNG, for a chat platform to show beside its messages:
 * the figure on a clear ground, in the same cells the app draws. The same look
 * always gives the same bytes. Slack takes an app's icon from 512 pixels a
 * side; two pixels to a byte keep that near 132 KB, well under what the server
 * takes. Throws for a look of more colours than four bits can name.
 */
export function mascotPng(look: MascotLook): Uint8Array {
  const fills = mascotFills(look, MASCOT_AT_REST);
  const palette: string[] = [];
  const indexOf = new Map<string, number>();
  for (const row of fills) {
    for (const fill of row) {
      if (fill === null || indexOf.has(fill)) continue;
      // Index 0 is the clear ground.
      indexOf.set(fill, palette.length + 1);
      palette.push(fill);
    }
  }
  if (palette.length > MAX_COLORS) {
    throw new Error(`a mascot of ${String(palette.length)} colours`);
  }
  const offset = (MASCOT_PNG_SIDE - fills.length * CELL) / 2;
  const cellAt = (pixel: number): number | null => {
    const cell = Math.floor((pixel - offset) / CELL);
    return pixel < offset || cell >= fills.length ? null : cell;
  };
  const stride = MASCOT_PNG_SIDE / 2 + 1;
  // Each scanline starts with filter type 0 (none), and index 0 is clear.
  const pixels = new Uint8Array(stride * MASCOT_PNG_SIDE);
  for (let y = 0; y < MASCOT_PNG_SIDE; y += 1) {
    const cellY = cellAt(y);
    if (cellY === null) continue;
    const row = fills[cellY];
    for (let x = 0; x < MASCOT_PNG_SIDE; x += 1) {
      const cellX = cellAt(x);
      const fill = cellX === null ? null : row[cellX];
      if (fill === null) continue;
      // The left pixel of a pair is the byte's high half.
      pixels[y * stride + 1 + (x >> 1)] |=
        (indexOf.get(fill) ?? 0) << (x % 2 === 0 ? 4 : 0);
    }
  }
  const rgb = palette.flatMap((fill) => [...rgbOf(fill)]);
  return concat([
    PNG_SIGNATURE,
    chunk("IHDR", header()),
    chunk("PLTE", Uint8Array.from([0, 0, 0, ...rgb])),
    chunk("tRNS", Uint8Array.of(0)),
    chunk("IDAT", zlibStored(pixels)),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

const PNG_SIGNATURE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

function header(): Uint8Array {
  const bytes = new Uint8Array(13);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, MASCOT_PNG_SIDE);
  view.setUint32(4, MASCOT_PNG_SIDE);
  // Bit depth 4, colour type 3 (indexed); default compression, filter and
  // no interlace.
  bytes[8] = 4;
  bytes[9] = 3;
  return bytes;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const typed = concat([new TextEncoder().encode(type), data]);
  const bytes = new Uint8Array(12 + data.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, data.length);
  bytes.set(typed, 4);
  view.setUint32(8 + data.length, crc32(typed));
  return bytes;
}

/** A zlib stream of uncompressed blocks: every decoder reads it, and it is exact. */
function zlibStored(data: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [Uint8Array.of(0x78, 0x01)];
  const blockMax = 0xffff;
  for (let start = 0; start < data.length; start += blockMax) {
    const block = data.subarray(start, start + blockMax);
    const last = start + blockMax >= data.length ? 1 : 0;
    const head = new Uint8Array(5);
    head[0] = last;
    head[1] = block.length & 0xff;
    head[2] = block.length >>> 8;
    head[3] = ~block.length & 0xff;
    head[4] = (~block.length >>> 8) & 0xff;
    parts.push(head, block);
  }
  const adler = new Uint8Array(4);
  new DataView(adler.buffer).setUint32(0, adler32(data));
  parts.push(adler);
  return concat(parts);
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function concat(parts: ReadonlyArray<Uint8Array>): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

/** A mascot fill, `#rrggbb` or `hsl(h s% l%)`, as its red, green and blue. */
function rgbOf(fill: string): readonly [number, number, number] {
  if (fill.startsWith("#")) {
    return [
      Number.parseInt(fill.slice(1, 3), 16),
      Number.parseInt(fill.slice(3, 5), 16),
      Number.parseInt(fill.slice(5, 7), 16),
    ];
  }
  const parts = /^hsl\((\d+) (\d+)% (\d+)%\)$/.exec(fill);
  if (parts === null) throw new Error(`not a mascot colour: ${fill}`);
  const h = Number(parts[1]);
  const s = Number(parts[2]) / 100;
  const l = Number(parts[3]) / 100;
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const channel = (n: number): number => {
    const k = (n + h / 30) % 12;
    const value = l - (chroma / 2) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255);
  };
  return [channel(0), channel(8), channel(4)];
}
