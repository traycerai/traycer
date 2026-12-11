/**
 * Bounded, lazy ZIP reader for `.pptx` OOXML packages using `fflate`'s
 * synchronous streaming decompressor.
 *
 * Uses `Inflate` / `Unzip` + `UnzipInflate` rather than `fflate`'s async APIs
 * because the async APIs spawn blob workers that the desktop CSP blocks
 * (`worker-src` falls back to `script-src 'self'`). Feeds small chunks and
 * counts REAL decompressed bytes in `ondata` (declared ZIP sizes can lie) so a
 * zip bomb cannot exhaust memory before the cap trips.
 *
 * Reads the ZIP Central Directory upfront so XML parts and slide media inflate
 * lazily on demand without re-scanning the entire package for every image.
 */
import { Inflate, Unzip, UnzipInflate } from "fflate";

export const MAX_PPTX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_PPTX_ENTRIES = 2_000;
export const MAX_PPTX_XML_PART_BYTES = 4 * 1024 * 1024;
export const MAX_PPTX_MEDIA_PART_BYTES = 16 * 1024 * 1024;
export const MAX_PPTX_TOTAL_XML_BYTES = 32 * 1024 * 1024;
export const MAX_PPTX_TOTAL_EXPANDED_BYTES = 64 * 1024 * 1024;
export const MAX_PPTX_SLIDES = 250;

const CHUNK_BYTES = 1024;
const YIELD_INTERVAL_MS = 8;

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LFH_SIGNATURE = 0x04034b50;

interface ZipDirectoryEntry {
  readonly path: string;
  readonly method: number;
  readonly flags: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

export interface PptxArchive {
  readonly has: (path: string) => boolean;
  readonly readText: (
    path: string,
    isCancelled: () => boolean,
  ) => Promise<string | null>;
  readonly readMediaBytes: (
    path: string,
    isCancelled: () => boolean,
  ) => Promise<Uint8Array | null>;
}

/** Normalizes a ZIP entry path and rejects traversal or invalid paths. */
export function normalizeArchivePath(raw: string): string | null {
  const cleaned = raw.replaceAll("\\", "/").replace(/^\/+/, "");
  if (cleaned.length === 0) return null;
  const parts: string[] = [];
  for (const segment of cleaned.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") return null;
    parts.push(segment);
  }
  return parts.length === 0 ? null : parts.join("/");
}

/** Resolves a relative OOXML target (e.g. `../media/image1.png`) against a base part path. */
export function resolveArchiveTarget(
  basePartPath: string,
  target: string,
): string | null {
  const normalizedTarget = target.replaceAll("\\", "/");
  if (normalizedTarget.startsWith("/")) {
    return normalizeArchivePath(normalizedTarget);
  }
  const slash = basePartPath.lastIndexOf("/");
  const baseDir = slash === -1 ? "" : basePartPath.slice(0, slash);
  const stack = baseDir === "" ? [] : baseDir.split("/");
  for (const segment of normalizedTarget.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(segment);
    }
  }
  return stack.length === 0 ? null : stack.join("/");
}

function hasZipMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06))
  );
}

function findEndOfCentralDirectory(bytes: Uint8Array): number {
  const minOffset = Math.max(0, bytes.byteLength - 22 - 65_535);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = bytes.byteLength - 22; offset >= minOffset; offset--) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
      const commentLength = view.getUint16(offset + 20, true);
      if (offset + 22 + commentLength === bytes.byteLength) {
        return offset;
      }
    }
  }
  return -1;
}

interface ParsedCdRecord {
  readonly entry: ZipDirectoryEntry | null;
  readonly nextCursor: number;
}

function parseCentralDirectoryRecord(input: {
  readonly bytes: Uint8Array;
  readonly view: DataView;
  readonly decoder: TextDecoder;
  readonly cursor: number;
  readonly cdEnd: number;
}): ParsedCdRecord | null {
  const { bytes, view, decoder, cursor, cdEnd } = input;
  if (cursor + 46 > cdEnd || view.getUint32(cursor, true) !== CD_SIGNATURE) {
    return null;
  }
  const flags = view.getUint16(cursor + 8, true);
  const method = view.getUint16(cursor + 10, true);
  const compressedSize = view.getUint32(cursor + 20, true);
  const uncompressedSize = view.getUint32(cursor + 24, true);
  const nameLength = view.getUint16(cursor + 28, true);
  const extraLength = view.getUint16(cursor + 30, true);
  const commentLength = view.getUint16(cursor + 32, true);
  const localHeaderOffset = view.getUint32(cursor + 42, true);
  if (
    compressedSize === 0xffffffff ||
    uncompressedSize === 0xffffffff ||
    localHeaderOffset === 0xffffffff
  ) {
    return null;
  }
  const nameEnd = cursor + 46 + nameLength;
  const nextCursor = nameEnd + extraLength + commentLength;
  if (nextCursor > cdEnd) return null;

  const rawName = decoder.decode(bytes.subarray(cursor + 46, nameEnd));
  if (rawName.endsWith("/")) {
    return { entry: null, nextCursor };
  }
  const normalized = normalizeArchivePath(rawName);
  return {
    entry:
      normalized === null
        ? null
        : {
            path: normalized,
            method,
            flags,
            compressedSize,
            uncompressedSize,
            localHeaderOffset,
          },
    nextCursor,
  };
}

function parseCentralDirectory(
  bytes: Uint8Array,
): ReadonlyMap<string, ZipDirectoryEntry> | null {
  const eocdOffset = findEndOfCentralDirectory(bytes);
  if (eocdOffset === -1) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const diskNumber = view.getUint16(eocdOffset + 4, true);
  const cdDisk = view.getUint16(eocdOffset + 6, true);
  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  // Multi-disk or ZIP64 sentinel values fall back to streaming Unzip.
  if (
    diskNumber !== 0 ||
    cdDisk !== 0 ||
    entryCount === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    return null;
  }
  if (entryCount > MAX_PPTX_ENTRIES) {
    throw new Error("Presentation exceeds the maximum entry count");
  }
  if (cdOffset + cdSize > bytes.byteLength) return null;

  const decoder = new TextDecoder();
  const entries = new Map<string, ZipDirectoryEntry>();
  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;
  for (let index = 0; index < entryCount; index++) {
    const parsed = parseCentralDirectoryRecord({
      bytes,
      view,
      decoder,
      cursor,
      cdEnd,
    });
    if (parsed === null) return null;
    if (parsed.entry !== null) {
      entries.set(parsed.entry.path, parsed.entry);
    }
    cursor = parsed.nextCursor;
  }
  return entries;
}

function yieldToMain(): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

function concatChunks(
  chunks: readonly Uint8Array[],
  total: number,
): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

async function inflateBounded(
  compressed: Uint8Array,
  maxPartBytes: number,
  remainingBudget: number,
  isCancelled: () => boolean,
): Promise<Uint8Array> {
  const limit = Math.min(maxPartBytes, remainingBudget);
  const chunks: Uint8Array[] = [];
  const state = { produced: 0, completed: false };

  const inflater = new Inflate((chunk, final) => {
    state.produced += chunk.byteLength;
    if (state.produced > limit) {
      throw new Error("Presentation expands beyond the safe preview limit");
    }
    if (chunk.byteLength > 0) {
      // Copy because fflate reuses its internal sliding window buffer.
      chunks.push(new Uint8Array(chunk));
    }
    if (final) state.completed = true;
  });

  let lastYield = performance.now();
  for (let offset = 0; offset < compressed.byteLength; offset += CHUNK_BYTES) {
    if (performance.now() - lastYield >= YIELD_INTERVAL_MS) {
      await yieldToMain();
      if (isCancelled()) return new Uint8Array(0);
      lastYield = performance.now();
    }
    const end = Math.min(offset + CHUNK_BYTES, compressed.byteLength);
    inflater.push(
      compressed.subarray(offset, end),
      end >= compressed.byteLength,
    );
  }
  if (!state.completed && compressed.byteLength === 0) {
    inflater.push(new Uint8Array(0), true);
  }
  return concatChunks(chunks, state.produced);
}

interface StreamingReadRequest {
  readonly archiveBytes: Uint8Array;
  readonly targetPath: string;
  readonly maxPartBytes: number;
  readonly remainingBudget: number;
  readonly isCancelled: () => boolean;
}

async function readViaStreamingUnzip(
  request: StreamingReadRequest,
): Promise<Uint8Array | null> {
  const limit = Math.min(request.maxPartBytes, request.remainingBudget);
  const chunks: Uint8Array[] = [];
  const state = { entryCount: 0, found: false, produced: 0 };

  const unzip = new Unzip((file) => {
    state.entryCount += 1;
    if (state.entryCount > MAX_PPTX_ENTRIES) {
      throw new Error("Presentation exceeds the maximum entry count");
    }
    const normalized = normalizeArchivePath(file.name);
    if (normalized !== request.targetPath) return;
    if ((file.originalSize ?? 0) > limit) {
      throw new Error("Presentation part exceeds the safe preview limit");
    }
    state.found = true;
    file.ondata = (error, chunk, _final) => {
      if (error !== null) throw error;
      state.produced += chunk.byteLength;
      if (state.produced > limit) {
        throw new Error("Presentation expands beyond the safe preview limit");
      }
      if (chunk.byteLength > 0) {
        chunks.push(new Uint8Array(chunk));
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);

  let lastYield = performance.now();
  for (
    let offset = 0;
    offset < request.archiveBytes.byteLength;
    offset += CHUNK_BYTES
  ) {
    if (performance.now() - lastYield >= YIELD_INTERVAL_MS) {
      await yieldToMain();
      if (request.isCancelled()) return null;
      lastYield = performance.now();
    }
    const end = Math.min(offset + CHUNK_BYTES, request.archiveBytes.byteLength);
    unzip.push(
      request.archiveBytes.subarray(offset, end),
      end >= request.archiveBytes.byteLength,
    );
  }
  return state.found ? concatChunks(chunks, state.produced) : null;
}

async function readDirectoryEntryPayload(input: {
  readonly bytes: Uint8Array;
  readonly view: DataView;
  readonly entry: ZipDirectoryEntry;
  readonly maxPartBytes: number;
  readonly remainingBudget: number;
  readonly isCancelled: () => boolean;
}): Promise<Uint8Array> {
  const { bytes, view, entry, maxPartBytes, remainingBudget, isCancelled } =
    input;
  const limit = Math.min(maxPartBytes, remainingBudget);
  if ((entry.flags & 0x01) !== 0) {
    throw new Error("Encrypted presentations cannot be previewed");
  }
  if (entry.uncompressedSize > limit) {
    throw new Error("Presentation part exceeds the safe preview limit");
  }
  const lfh = entry.localHeaderOffset;
  if (lfh + 30 > bytes.byteLength) {
    throw new Error("Corrupt ZIP local file header");
  }
  if (view.getUint32(lfh, true) !== LFH_SIGNATURE) {
    throw new Error("Invalid ZIP local file header signature");
  }
  const dataStart =
    lfh + 30 + view.getUint16(lfh + 26, true) + view.getUint16(lfh + 28, true);
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.byteLength) {
    throw new Error("Truncated ZIP entry payload");
  }
  const rawSlice = bytes.subarray(dataStart, dataEnd);
  if (entry.method === 0) {
    if (rawSlice.byteLength > limit) {
      throw new Error("Presentation part exceeds the safe preview limit");
    }
    return rawSlice;
  }
  if (entry.method === 8) {
    return inflateBounded(rawSlice, maxPartBytes, remainingBudget, isCancelled);
  }
  throw new Error(`Unsupported ZIP compression method ${entry.method}`);
}

function decodeXmlBytes(raw: Uint8Array): string {
  if (raw.byteLength >= 2) {
    if (raw[0] === 0xff && raw[1] === 0xfe) {
      return new TextDecoder("utf-16le").decode(raw);
    }
    if (raw[0] === 0xfe && raw[1] === 0xff) {
      return new TextDecoder("utf-16be").decode(raw);
    }
  }
  return new TextDecoder("utf-8").decode(raw);
}

/**
 * Opens a `.pptx` byte buffer as a bounded lazy archive. Rejects non-ZIP
 * containers (including legacy binary `.ppt` and password-protected CFB files)
 * and archives exceeding the compressed size or entry caps.
 */
export function openPptxArchive(bytes: Uint8Array): PptxArchive {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_PPTX_FILE_BYTES) {
    throw new Error("Presentation file size is outside preview limits");
  }
  if (!hasZipMagic(bytes)) {
    throw new Error("Presentation is not a valid .pptx ZIP package");
  }

  const directory = parseCentralDirectory(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const textCache = new Map<string, string | null>();
  const mediaCache = new Map<string, Uint8Array | null>();
  let totalXmlBytes = 0;
  let totalExpandedBytes = 0;
  let readChain: Promise<void> = Promise.resolve();

  async function readEntrySerial(
    normalized: string,
    maxPartBytes: number,
    trackXmlBudget: boolean,
    isCancelled: () => boolean,
  ): Promise<Uint8Array | null> {
    if (isCancelled()) return null;

    const remainingGlobal = MAX_PPTX_TOTAL_EXPANDED_BYTES - totalExpandedBytes;
    const remainingBudget = trackXmlBudget
      ? Math.min(remainingGlobal, MAX_PPTX_TOTAL_XML_BYTES - totalXmlBytes)
      : remainingGlobal;
    if (remainingBudget <= 0) {
      throw new Error("Presentation expands beyond the safe preview limit");
    }

    let inflated: Uint8Array | null = null;
    if (directory === null) {
      inflated = await readViaStreamingUnzip({
        archiveBytes: bytes,
        targetPath: normalized,
        maxPartBytes,
        remainingBudget,
        isCancelled,
      });
    } else {
      const entry = directory.get(normalized);
      if (entry === undefined) return null;
      inflated = await readDirectoryEntryPayload({
        bytes,
        view,
        entry,
        maxPartBytes,
        remainingBudget,
        isCancelled,
      });
    }

    if (isCancelled() || inflated === null) return null;
    totalExpandedBytes += inflated.byteLength;
    if (trackXmlBudget) {
      totalXmlBytes += inflated.byteLength;
    }
    if (
      totalExpandedBytes > MAX_PPTX_TOTAL_EXPANDED_BYTES ||
      totalXmlBytes > MAX_PPTX_TOTAL_XML_BYTES
    ) {
      throw new Error("Presentation expands beyond the safe preview limit");
    }
    return inflated;
  }

  async function readEntry(
    path: string,
    maxPartBytes: number,
    trackXmlBudget: boolean,
    isCancelled: () => boolean,
  ): Promise<Uint8Array | null> {
    const normalized = normalizeArchivePath(path);
    if (normalized === null) return null;

    let releaseTurn: () => void = () => {};
    const previousTurn = readChain;
    readChain = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    await previousTurn;
    try {
      return await readEntrySerial(
        normalized,
        maxPartBytes,
        trackXmlBudget,
        isCancelled,
      );
    } finally {
      releaseTurn();
    }
  }

  return {
    has: (path) => {
      const normalized = normalizeArchivePath(path);
      if (normalized === null) return false;
      return directory === null ? true : directory.has(normalized);
    },
    readText: async (path, isCancelled) => {
      const normalized = normalizeArchivePath(path);
      if (normalized === null) return null;
      const cached = textCache.get(normalized);
      if (cached !== undefined) return cached;
      const raw = await readEntry(
        normalized,
        MAX_PPTX_XML_PART_BYTES,
        true,
        isCancelled,
      );
      if (isCancelled()) return null;
      if (raw === null) {
        textCache.set(normalized, null);
        return null;
      }
      const text = decodeXmlBytes(raw);
      textCache.set(normalized, text);
      return text;
    },
    readMediaBytes: async (path, isCancelled) => {
      const normalized = normalizeArchivePath(path);
      if (normalized === null) return null;
      const cached = mediaCache.get(normalized);
      if (cached !== undefined) return cached;
      const raw = await readEntry(
        normalized,
        MAX_PPTX_MEDIA_PART_BYTES,
        false,
        isCancelled,
      );
      if (isCancelled()) return null;
      mediaCache.set(normalized, raw);
      return raw;
    },
  };
}
