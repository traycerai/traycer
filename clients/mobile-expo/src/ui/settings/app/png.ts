import { unzlibSync, Zlib } from "fflate";

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** Samples per pixel by PNG color type: gray, RGB, gray + alpha, RGBA. */
const SAMPLES: Readonly<Record<number, number>> = { 0: 1, 2: 3, 4: 2, 6: 4 };

const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte;
  for (let bit = 0; bit < 8; bit += 1)
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value;
});

function crc(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (let at = 0; at < bytes.length; at += 1)
    value = (crcTable[(value ^ (bytes[at] ?? 0)) & 0xff] ?? 0) ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function paeth(left: number, up: number, corner: number): number {
  const estimate = left + up - corner;
  const toLeft = Math.abs(estimate - left);
  const toUp = Math.abs(estimate - up);
  const toCorner = Math.abs(estimate - corner);
  if (toLeft <= toUp && toLeft <= toCorner) return left;
  return toUp <= toCorner ? up : corner;
}

/** Undoes each row's filter in place. A row is its filter byte, then samples. */
function unfilter(raw: Uint8Array, stride: number, step: number) {
  for (let start = 0; start < raw.length; start += stride) {
    const filter = raw[start];
    for (let at = start + 1; at < start + stride; at += 1) {
      const left = at - step > start ? (raw[at - step] ?? 0) : 0;
      const up = start > 0 ? (raw[at - stride] ?? 0) : 0;
      const corner =
        start > 0 && at - step > start ? (raw[at - stride - step] ?? 0) : 0;
      const predicted =
        filter === 1
          ? left
          : filter === 2
            ? up
            : filter === 3
              ? (left + up) >> 1
              : filter === 4
                ? paeth(left, up, corner)
                : 0;
      raw[at] = (raw[at] ?? 0) + predicted;
    }
  }
}

/** Reads the PNGs the phone's own encoder writes: no palette, not interlaced. */
export function decodePng(bytes: Uint8Array): ImageData {
  if (SIGNATURE.some((byte, index) => bytes[index] !== byte))
    throw new Error("Not a PNG.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const depth = view.getUint8(24);
  const samples = SAMPLES[view.getUint8(25)];
  if (samples === undefined || depth < 8 || view.getUint8(28) !== 0)
    throw new Error("Unsupported PNG.");
  const parts: Uint8Array[] = [];
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = view.getUint32(at);
    if (view.getUint32(at + 4) === 0x49444154)
      parts.push(bytes.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const packed = new Uint8Array(
    parts.reduce((total, part) => total + part.length, 0),
  );
  let filled = 0;
  for (const part of parts) {
    packed.set(part, filled);
    filled += part.length;
  }
  const raw = unzlibSync(packed);
  const size = depth / 8;
  const step = samples * size;
  const stride = width * step + 1;
  if (raw.length < stride * height) throw new Error("Truncated PNG.");
  unfilter(raw, stride, step);
  const data = new Uint8ClampedArray(width * height * 4);
  const colored = samples >= 3;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const from = y * stride + 1 + x * step;
      const to = (y * width + x) * 4;
      data[to] = raw[from] ?? 0;
      data[to + 1] = raw[colored ? from + size : from] ?? 0;
      data[to + 2] = raw[colored ? from + size * 2 : from] ?? 0;
      data[to + 3] = 255;
    }
  }
  return { width, height, data, colorSpace: "srgb" };
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(body.length + 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, body.length);
  for (let index = 0; index < 4; index += 1)
    bytes[index + 4] = type.charCodeAt(index);
  bytes.set(body, 8);
  view.setUint32(body.length + 8, crc(bytes.subarray(4, body.length + 8)));
  return bytes;
}

/** Rows of the source drawn between two pauses. */
const ROWS = 8;

/**
 * The opaque picture with each pixel drawn `scale` pixels square, so that a
 * view which smooths what it enlarges still shows hard-edged dots. Stored
 * uncompressed: the file is a local cache, and packing it costs more time.
 * A full screen is long work, so it calls `pause` between its parts.
 */
export async function encodeEnlargedPng(
  { width, height, data }: ImageData,
  scale: number,
  pause: () => Promise<void>,
): Promise<Uint8Array> {
  const stride = width * scale * 3 + 1;
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width * scale);
  view.setUint32(4, height * scale);
  header[8] = 8;
  header[9] = 2;
  const parts = [Uint8Array.from(SIGNATURE), chunk("IHDR", header)];
  const packed = new Zlib({ level: 0 }, (bytes) => {
    if (bytes.length > 0) parts.push(chunk("IDAT", bytes));
  });
  for (let top = 0; top < height; top += ROWS) {
    if (top > 0) await pause();
    const rows = Math.min(ROWS, height - top);
    const raw = new Uint8Array(stride * rows * scale);
    for (let y = 0; y < rows; y += 1) {
      const row = y * scale * stride;
      let to = row + 1;
      for (let x = 0; x < width; x += 1) {
        const from = ((top + y) * width + x) * 4;
        for (let copy = 0; copy < scale; copy += 1) {
          raw[to] = data[from] ?? 0;
          raw[to + 1] = data[from + 1] ?? 0;
          raw[to + 2] = data[from + 2] ?? 0;
          to += 3;
        }
      }
      for (let copy = 1; copy < scale; copy += 1)
        raw.copyWithin(row + copy * stride, row, row + stride);
    }
    packed.push(raw, top + rows === height);
  }
  parts.push(chunk("IEND", new Uint8Array(0)));
  const file = new Uint8Array(
    parts.reduce((total, part) => total + part.length, 0),
  );
  let at = 0;
  for (const part of parts) {
    file.set(part, at);
    at += part.length;
  }
  return file;
}
