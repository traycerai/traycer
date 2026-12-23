import {
  estimatedStringBytesFromWidth,
  retainedValueSize,
  type RetainedValueSize,
} from "./retained-value-size";

function hasShortJsonEscape(code: number): boolean {
  return (
    code === 0x22 ||
    code === 0x5c ||
    code === 0x08 ||
    code === 0x0c ||
    code === 0x0a ||
    code === 0x0d ||
    code === 0x09
  );
}

// Printable ASCII other than `"` and `\` is one JSON byte per character, so
// a string made only of it (ids, field names, most titles) needs no per-code
// walk. The result is the walk's.
const PLAIN_JSON_ASCII = /^[\x20\x21\x23-\x5b\x5d-\x7e]*$/;

function stringSize(value: string): RetainedValueSize {
  if (PLAIN_JSON_ASCII.test(value)) {
    return {
      rawBytes: value.length + 2,
      estimatedHeapBytes: estimatedStringBytesFromWidth(value.length, 1),
    };
  }
  let rawBytes = 2;
  let width: 1 | 2 = 1;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code > 0xff) width = 2;
    if (hasShortJsonEscape(code)) {
      rawBytes += 2;
    } else if (code < 0x20) {
      rawBytes += 6;
    } else if (code < 0x80) {
      rawBytes += 1;
    } else if (code < 0x800) {
      rawBytes += 2;
    } else if (code >= 0xd800 && code <= 0xdfff) {
      const next = value.charCodeAt(index + 1);
      if (code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        rawBytes += 4;
        index += 1;
      } else {
        rawBytes += 6;
      }
    } else {
      rawBytes += 3;
    }
  }
  return {
    rawBytes,
    estimatedHeapBytes: estimatedStringBytesFromWidth(value.length, width),
  };
}

function primitiveSize(value: unknown): RetainedValueSize {
  if (typeof value === "string") return stringSize(value);
  if (typeof value === "number") {
    return { rawBytes: JSON.stringify(value).length, estimatedHeapBytes: 0 };
  }
  if (typeof value === "boolean") {
    return { rawBytes: value ? 4 : 5, estimatedHeapBytes: 0 };
  }
  if (value === null) return { rawBytes: 4, estimatedHeapBytes: 0 };
  return retainedValueSize(value);
}

interface TrackedValue {
  readonly value: unknown;
  readonly primitiveSize: RetainedValueSize | null;
}

interface ObjectNode {
  // A cached node measures only its own container, keys, and primitive fields.
  // Child objects are charged separately so aliases anywhere in the graph
  // contribute once, even when distinct top-level slices share rows.
  readonly ownSize: RetainedValueSize;
  readonly children: readonly object[];
  // JSON emits every reference, even when the heap shares its target.
  serializedRawBytes: number;
  references: number;
}

/** V8 calibration floor for one populated projection's maps and node cache. */
export const MAIN_PROJECTION_BOOKKEEPING_HEAP_BYTES = 1280;

/**
 * The main-thread projection is a structured-cloned graph separate from the
 * worker's row tables. The wire publishes changed top-level keys only. Keep
 * reference counts for their shared nested objects and cache each object's
 * own measurement, so a changed slice does not re-encode unchanged row text.
 */
export function createMainProjectionAccount(): {
  recordPatch(patch: object): RetainedValueSize | null;
} {
  const values = new Map<string, TrackedValue>();
  const nodes = new WeakMap<object, ObjectNode>();
  let rawBytes = 0;
  let estimatedHeapBytes = 0;

  const sizeOfKey = (key: string, keySizes: Map<string, number>): number => {
    const cached = keySizes.get(key);
    if (cached !== undefined) return cached;
    const size = stringSize(key).rawBytes;
    keySizes.set(key, size);
    return size;
  };

  const nodeFor = (
    value: object,
    keySizes: Map<string, number>,
  ): ObjectNode => {
    const cached = nodes.get(value);
    if (cached !== undefined) return cached;

    const prototype = Reflect.getPrototypeOf(value);
    if (
      !(
        Array.isArray(value) ||
        prototype === Object.prototype ||
        prototype === null
      )
    ) {
      // Projections are JSON-shaped. Preserve the existing estimator for an
      // unexpected opaque object rather than treating it as an empty shell.
      const size = retainedValueSize(value);
      const node = {
        ownSize: size,
        children: [],
        serializedRawBytes: size.rawBytes,
        references: 0,
      };
      nodes.set(value, node);
      return node;
    }

    let ownRawBytes = 2;
    let ownEstimatedHeapBytes: number;
    const children: object[] = [];
    if (Array.isArray(value)) {
      ownRawBytes += Math.max(0, value.length - 1);
      ownEstimatedHeapBytes = 32 + value.length * 8;
      for (const entry of value as readonly unknown[]) {
        const child = entry === undefined ? null : entry;
        if (typeof child === "object" && child !== null) {
          children.push(child);
        } else {
          const size = primitiveSize(child);
          ownRawBytes += size.rawBytes;
          ownEstimatedHeapBytes += size.estimatedHeapBytes;
        }
      }
    } else {
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record);
      ownEstimatedHeapBytes = 40 + keys.length * 16;
      let included = 0;
      for (const key of keys) {
        const entry = record[key];
        if (entry === undefined) continue;
        if (included > 0) ownRawBytes += 1;
        included += 1;
        ownRawBytes += sizeOfKey(key, keySizes) + 1;
        if (typeof entry === "object" && entry !== null) {
          children.push(entry);
        } else {
          const size = primitiveSize(entry);
          ownRawBytes += size.rawBytes;
          ownEstimatedHeapBytes += size.estimatedHeapBytes;
        }
      }
    }
    const node = {
      ownSize: {
        rawBytes: ownRawBytes,
        estimatedHeapBytes: ownEstimatedHeapBytes,
      },
      children,
      serializedRawBytes: ownRawBytes,
      references: 0,
    };
    nodes.set(value, node);
    // Cache the raw size of this JSON subtree. A changed root can then count
    // every serialized alias without re-encoding unchanged row text.
    for (const child of children) {
      node.serializedRawBytes += nodeFor(child, keySizes).serializedRawBytes;
    }
    return node;
  };

  const attachObject = (value: object, keySizes: Map<string, number>): void => {
    const node = nodeFor(value, keySizes);
    node.references += 1;
    if (node.references !== 1) return;
    estimatedHeapBytes += node.ownSize.estimatedHeapBytes;
    for (const child of node.children) attachObject(child, keySizes);
  };

  const detachObject = (value: object, keySizes: Map<string, number>): void => {
    const node = nodeFor(value, keySizes);
    node.references -= 1;
    if (node.references !== 0) return;
    estimatedHeapBytes -= node.ownSize.estimatedHeapBytes;
    for (const child of node.children) detachObject(child, keySizes);
  };

  const attach = (
    tracked: TrackedValue,
    keySizes: Map<string, number>,
  ): void => {
    if (typeof tracked.value === "object" && tracked.value !== null) {
      rawBytes += nodeFor(tracked.value, keySizes).serializedRawBytes;
      attachObject(tracked.value, keySizes);
      return;
    }
    if (tracked.primitiveSize === null) return;
    rawBytes += tracked.primitiveSize.rawBytes;
    estimatedHeapBytes += tracked.primitiveSize.estimatedHeapBytes;
  };

  const detach = (
    tracked: TrackedValue,
    keySizes: Map<string, number>,
  ): void => {
    if (typeof tracked.value === "object" && tracked.value !== null) {
      rawBytes -= nodeFor(tracked.value, keySizes).serializedRawBytes;
      detachObject(tracked.value, keySizes);
      return;
    }
    if (tracked.primitiveSize === null) return;
    rawBytes -= tracked.primitiveSize.rawBytes;
    estimatedHeapBytes -= tracked.primitiveSize.estimatedHeapBytes;
  };

  return {
    recordPatch(patch): RetainedValueSize | null {
      const replaced: TrackedValue[] = [];
      const added: TrackedValue[] = [];
      for (const [key, value] of Object.entries(
        patch as Record<string, unknown>,
      )) {
        if (value === undefined || values.get(key)?.value === value) continue;
        const previous = values.get(key);
        if (previous !== undefined) replaced.push(previous);
        const next = {
          value,
          primitiveSize:
            typeof value === "object" && value !== null
              ? null
              : retainedValueSize(value),
        };
        values.set(key, next);
        added.push(next);
      }
      if (added.length === 0) return null;
      const keySizes = new Map<string, number>();
      // Attach new roots first. Unchanged rows still referenced by old roots
      // never drop to zero and their cached children need no revisit.
      for (const value of added) attach(value, keySizes);
      for (const value of replaced) detach(value, keySizes);
      return {
        rawBytes,
        estimatedHeapBytes:
          estimatedHeapBytes + MAIN_PROJECTION_BOOKKEEPING_HEAP_BYTES,
      };
    },
  };
}
