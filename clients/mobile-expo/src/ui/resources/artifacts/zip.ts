import type { ArtifactManifest } from "@/lib/sandbox/artifact-serving/artifact-manifest";
import { isArtifactPath } from "@/lib/sandbox/artifact-serving/artifact-address";
import type { FileHandle } from "expo-file-system";

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_FILES = 4096;

const encoder = new TextEncoder();
const crcs = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1)
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

/** How much is checked before the screen gets a turn. */
const SLICE = 256 * 1024;

/** Continues a checksum. It starts at `0xffffffff` and ends inverted. */
export function crcAfter(crc: number, bytes: Uint8Array): number {
  for (const byte of bytes) crc = crcs[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return crc;
}

function pause(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function record(size: number, name: Uint8Array): [Uint8Array, DataView] {
  const bytes = new Uint8Array(size + name.length);
  bytes.set(name, size);
  return [bytes, new DataView(bytes.buffer)];
}

/** 1 January 1980, the first day the format can say. */
const NO_DATE = 0x21;
/** Names are UTF-8. */
const UTF8 = 0x800;

export interface ZipEntry {
  readonly path: string;
  /** Hands over the contents in order, waiting for each piece to be taken. */
  readonly read: (take: (piece: Uint8Array) => Promise<void>) => Promise<void>;
}

/** Archives the files as they are, without compressing them again. */
export async function writeZip(
  out: Pick<FileHandle, "offset" | "writeBytes">,
  entries: readonly ZipEntry[],
): Promise<void> {
  const directory: Uint8Array[] = [];
  let offset = 0;
  const add = async (part: Uint8Array): Promise<void> => {
    await out.writeBytes(part);
    offset += part.length;
  };
  for (const { path, read } of entries) {
    const name = encoder.encode(path);
    const start = offset;
    const [local, at] = record(30, name);
    at.setUint32(0, 0x04034b50, true);
    at.setUint16(4, 20, true);
    at.setUint16(6, UTF8, true);
    at.setUint16(12, NO_DATE, true);
    at.setUint16(26, name.length, true);
    await add(local);
    let running = 0xffffffff;
    let size = 0;
    await read(async (piece) => {
      for (let from = 0; from < piece.length; from += SLICE) {
        if (from > 0) await pause();
        running = crcAfter(running, piece.subarray(from, from + SLICE));
      }
      size += piece.length;
      await add(piece);
    });
    const crc = (running ^ 0xffffffff) >>> 0;
    at.setUint32(14, crc, true);
    at.setUint32(18, size, true);
    at.setUint32(22, size, true);
    out.offset = start;
    await out.writeBytes(local);
    out.offset = offset;
    const [entry, to] = record(46, name);
    to.setUint32(0, 0x02014b50, true);
    to.setUint16(4, 20, true);
    to.setUint16(6, 20, true);
    to.setUint16(8, UTF8, true);
    to.setUint16(14, NO_DATE, true);
    to.setUint32(16, crc, true);
    to.setUint32(20, size, true);
    to.setUint32(24, size, true);
    to.setUint16(28, name.length, true);
    to.setUint32(42, start, true);
    directory.push(entry);
  }
  const listed = offset;
  for (const entry of directory) await add(entry);
  const [end, last] = record(22, new Uint8Array());
  last.setUint32(0, 0x06054b50, true);
  last.setUint16(8, directory.length, true);
  last.setUint16(10, directory.length, true);
  last.setUint32(12, offset - listed, true);
  last.setUint32(16, listed, true);
  await add(end);
}

/** Why the files cannot be saved together, or `null` when they can. */
export function zipRefusal(manifest: ArtifactManifest): string | null {
  const files = Object.entries(manifest.files);
  if (files.length === 0) return "This artifact has no files to download.";
  if (files.length > MAX_FILES)
    return "This artifact has too many files to download as a ZIP.";
  if (files.some(([path]) => !isArtifactPath(path) || path.includes(":")))
    return "This artifact contains a file path that cannot be exported.";
  if (files.reduce((sum, [, file]) => sum + file.byteLength, 0) > MAX_BYTES)
    return "This artifact is too large to download. ZIP downloads support up to 64 MB of files.";
  return null;
}
