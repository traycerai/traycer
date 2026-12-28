/**
 * Two deliberately different measurements of a retained, JSON-shaped value.
 * `rawBytes` is its UTF-8 JSON representation; `estimatedHeapBytes` models
 * the objects and strings that remain live after the input frame is gone.
 * Neither is a measurement of the renderer process or of a Y.Doc.
 *
 * Call this for a changed row or store slice, never for a whole replica on
 * every frame. Shared objects are charged once in the heap estimate; their
 * content appears at every reference in the serialized JSON size.
 */
export interface RetainedValueSize {
  readonly rawBytes: number;
  readonly estimatedHeapBytes: number;
}

const textEncoder = new TextEncoder();
const LONG_STRING_LENGTH = 64 * 1024;

export function v8StringWidth(value: string): 1 | 2 {
  // V8 uses one-byte strings when every UTF-16 code unit fits in Latin-1.
  if (value.length >= LONG_STRING_LENGTH) {
    return /[\u0100-\uffff]/.test(value) ? 2 : 1;
  }
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) > 0xff) return 2;
  }
  return 1;
}

export function estimatedStringBytesFromWidth(
  length: number,
  width: 1 | 2,
): number {
  return 24 + Math.ceil((length * width + 1) / 8) * 8;
}

function estimatedStringBytes(value: string): number {
  return estimatedStringBytesFromWidth(value.length, v8StringWidth(value));
}

/** A plain object with `entries` own properties, without what they hold. */
export function estimatedObjectShellBytes(entries: number): number {
  return 40 + entries * 16;
}

/** An array of `length` elements, without what they hold. */
export function estimatedArrayShellBytes(length: number): number {
  return 32 + length * 8;
}

/** A `Map` of `size` entries, without its keys and values. */
export function estimatedMapShellBytes(size: number): number {
  return 48 + size * 32;
}

function estimatedValueBytes(value: unknown, seen: WeakSet<object>): number {
  if (typeof value === "string") return estimatedStringBytes(value);
  if (typeof value !== "object" || value === null) return 0;
  if (seen.has(value)) return 0;
  seen.add(value);
  if (value instanceof Uint8Array) return 32 + value.byteLength;
  if (value instanceof Set) {
    let bytes = 48 + value.size * 24;
    for (const entry of value) bytes += estimatedValueBytes(entry, seen);
    return bytes;
  }
  if (value instanceof Map) {
    let bytes = estimatedMapShellBytes(value.size);
    for (const [key, entry] of value) {
      bytes += estimatedValueBytes(key, seen);
      bytes += estimatedValueBytes(entry, seen);
    }
    return bytes;
  }
  if (Array.isArray(value)) {
    let bytes = estimatedArrayShellBytes(value.length);
    for (const entry of value) bytes += estimatedValueBytes(entry, seen);
    return bytes;
  }
  const entries = Object.entries(value);
  let bytes = estimatedObjectShellBytes(entries.length);
  for (const [, entry] of entries) {
    // Property names are shared by objects with the same V8 shape. Charging
    // a new heap string for every key on every row overstates many-row heaps.
    bytes += estimatedValueBytes(entry, seen);
  }
  return bytes;
}

/** `estimatedHeapBytes` of {@link retainedValueSize}, without serializing. */
export function estimatedHeapBytes(value: unknown): number {
  return estimatedValueBytes(value, new WeakSet());
}

export function retainedValueSize(value: unknown): RetainedValueSize {
  let omittedBytes = 0;
  const json = JSON.stringify(value, (_key, entry: unknown): unknown => {
    // For large strings such as inline images, leave both quotes in JSON
    // and count unescaped printable ASCII separately. Exclude double
    // quotes (0x22) and backslashes (0x5c), which need escaping.
    if (
      typeof entry === "string" &&
      entry.length >= LONG_STRING_LENGTH &&
      !/[^\x20-\x21\x23-\x5b\x5d-\x7e]/.test(entry)
    ) {
      omittedBytes += entry.length;
      return "";
    }
    if (entry instanceof Set) return [...entry];
    if (entry instanceof Map) return [...entry.entries()];
    return entry;
  });
  return {
    rawBytes: textEncoder.encode(json).byteLength + omittedBytes,
    estimatedHeapBytes: estimatedHeapBytes(value),
  };
}
