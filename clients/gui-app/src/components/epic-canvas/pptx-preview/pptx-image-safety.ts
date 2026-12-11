/**
 * Sniffs embedded presentation image formats from magic bytes and validates
 * raster dimensions against the 50 MP decompression-bomb budget before
 * creating blob URLs.
 *
 * Embedded images inside `.pptx` files bypass the host asset-stream validator,
 * so the client enforces the same single-canvas pixel cap here. Embedded SVGs
 * are validated as UTF-8 `<svg` markup and rendered strictly as `<img src="blob:...">`
 * (never inline DOM) so any scripts inside them cannot execute.
 */

export const MAX_EMBEDDED_IMAGE_PIXELS = 50_000_000;

export type RasterMediaType =
  | "image/png"
  | "image/jpeg"
  | "image/gif"
  | "image/webp";

export type SniffedMedia =
  | {
      readonly kind: "image";
      readonly mediaType: RasterMediaType | "image/svg+xml";
    }
  | {
      readonly kind: "unsupported";
      readonly label: string;
    };

interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_MAGIC = [0xff, 0xd8, 0xff] as const;
const GIF87_MAGIC = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61] as const;
const GIF89_MAGIC = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61] as const;
const RIFF_MAGIC = [0x52, 0x49, 0x46, 0x46] as const;
const WEBP_MAGIC = [0x57, 0x45, 0x42, 0x50] as const;
const EMF_REC_MAGIC = [0x01, 0x00] as const;
const EMF_SIG_MAGIC = [0x20, 0x45, 0x4d, 0x46] as const;
const WMF_PLACEABLE_MAGIC = [0xd7, 0xcd, 0xc6, 0x9a] as const;

function matchesBytesAt(
  bytes: Uint8Array,
  offset: number,
  expected: readonly number[],
): boolean {
  if (bytes.byteLength < offset + expected.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (bytes[offset + i] !== expected[i]) return false;
  }
  return true;
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readUint24LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

function pngDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.byteLength < 24) return null;
  // IHDR chunk follows the 8-byte PNG signature.
  if (!matchesBytesAt(bytes, 12, [0x49, 0x48, 0x44, 0x52])) return null;
  return {
    width: readUint32BE(bytes, 16),
    height: readUint32BE(bytes, 20),
  };
}

function gifDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.byteLength < 10) return null;
  return {
    width: readUint16LE(bytes, 6),
    height: readUint16LE(bytes, 8),
  };
}

function isStandaloneJpegMarker(marker: number): boolean {
  return (
    marker === 0xd8 ||
    marker === 0xd9 ||
    marker === 0x01 ||
    (marker >= 0xd0 && marker <= 0xd7)
  );
}

function isJpegSofMarker(marker: number): boolean {
  return (
    (marker >= 0xc0 && marker <= 0xc3) ||
    (marker >= 0xc5 && marker <= 0xc7) ||
    (marker >= 0xc9 && marker <= 0xcb) ||
    (marker >= 0xcd && marker <= 0xcf)
  );
}

function jpegDimensions(bytes: Uint8Array): ImageDimensions | null {
  let offset = 2;
  while (offset + 4 <= bytes.byteLength) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.byteLength && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.byteLength) return null;
    const marker = bytes[offset];
    offset += 1;
    if (isStandaloneJpegMarker(marker)) continue;
    if (offset + 2 > bytes.byteLength) return null;
    const segmentLength = readUint16BE(bytes, offset);
    if (segmentLength < 2 || offset + segmentLength > bytes.byteLength) {
      return null;
    }
    if (isJpegSofMarker(marker)) {
      if (offset + 7 > bytes.byteLength) return null;
      return {
        height: readUint16BE(bytes, offset + 3),
        width: readUint16BE(bytes, offset + 5),
      };
    }
    offset += segmentLength;
  }
  return null;
}

function webpDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.byteLength < 30) return null;
  const tag = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (tag === "VP8X") {
    return {
      width: readUint24LE(bytes, 24) + 1,
      height: readUint24LE(bytes, 27) + 1,
    };
  }
  if (tag === "VP8 ") {
    if (!matchesBytesAt(bytes, 23, [0x9d, 0x01, 0x2a])) return null;
    return {
      width: readUint16LE(bytes, 26) & 0x3fff,
      height: readUint16LE(bytes, 28) & 0x3fff,
    };
  }
  if (tag === "VP8L") {
    if (bytes[20] !== 0x2f) return null;
    const bits =
      bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >> 14) & 0x3fff) + 1,
    };
  }
  return null;
}

function looksLikeSvg(bytes: Uint8Array): boolean {
  const sample = new TextDecoder("utf-8", { fatal: false }).decode(
    bytes.subarray(0, Math.min(bytes.byteLength, 2048)),
  );
  let pos = sample.startsWith("\uFEFF") ? 1 : 0;
  while (pos < sample.length) {
    while (pos < sample.length && /\s/.test(sample.charAt(pos))) pos += 1;
    if (sample.startsWith("<?", pos)) {
      const end = sample.indexOf("?>", pos + 2);
      if (end === -1) return false;
      pos = end + 2;
      continue;
    }
    if (sample.startsWith("<!--", pos)) {
      const end = sample.indexOf("-->", pos + 4);
      if (end === -1) return false;
      pos = end + 3;
      continue;
    }
    break;
  }
  return /^<svg(?:\s|>|\/)/i.test(sample.slice(pos));
}

function rasterResult(
  dims: ImageDimensions | null,
  mediaType: RasterMediaType,
): SniffedMedia {
  if (dims === null || dims.width <= 0 || dims.height <= 0) {
    return { kind: "unsupported", label: "Unsupported image" };
  }
  if (dims.width * dims.height > MAX_EMBEDDED_IMAGE_PIXELS) {
    return { kind: "unsupported", label: "Image too large to preview" };
  }
  return { kind: "image", mediaType };
}

function isEmf(bytes: Uint8Array, archivePath: string): boolean {
  return (
    /\.emf$/i.test(archivePath) ||
    (matchesBytesAt(bytes, 0, EMF_REC_MAGIC) &&
      matchesBytesAt(bytes, 40, EMF_SIG_MAGIC))
  );
}

function isWmf(bytes: Uint8Array, archivePath: string): boolean {
  return (
    /\.wmf$/i.test(archivePath) || matchesBytesAt(bytes, 0, WMF_PLACEABLE_MAGIC)
  );
}

export function sniffSafeEmbeddedImage(
  bytes: Uint8Array,
  archivePath: string,
): SniffedMedia {
  if (matchesBytesAt(bytes, 0, PNG_MAGIC)) {
    return rasterResult(pngDimensions(bytes), "image/png");
  }
  if (matchesBytesAt(bytes, 0, JPEG_MAGIC)) {
    return rasterResult(jpegDimensions(bytes), "image/jpeg");
  }
  if (
    matchesBytesAt(bytes, 0, GIF87_MAGIC) ||
    matchesBytesAt(bytes, 0, GIF89_MAGIC)
  ) {
    return rasterResult(gifDimensions(bytes), "image/gif");
  }
  if (
    matchesBytesAt(bytes, 0, RIFF_MAGIC) &&
    matchesBytesAt(bytes, 8, WEBP_MAGIC)
  ) {
    return rasterResult(webpDimensions(bytes), "image/webp");
  }
  if (isEmf(bytes, archivePath)) {
    return { kind: "unsupported", label: "EMF graphic" };
  }
  if (isWmf(bytes, archivePath)) {
    return { kind: "unsupported", label: "WMF graphic" };
  }
  // SVG (only served as an <img> blob URL, never inline DOM)
  if (looksLikeSvg(bytes)) {
    return { kind: "image", mediaType: "image/svg+xml" };
  }
  return { kind: "unsupported", label: "Unsupported image" };
}
