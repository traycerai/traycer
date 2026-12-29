/**
 * What one task's artifact index holds in memory, as the epic-replicas plane
 * charges it: estimated heap (`retained-value-size.ts`), for the store and the
 * released pin answers its session keeps.
 *
 * The store never mutates a level, a range, a row, a pin or an answer; it
 * replaces them. So each is sized once, by identity, and a measure adds up
 * sizes already known: a row sized once is never walked again, in the range
 * it came in or in any range cut from it.
 */
import {
  estimatedArrayShellBytes,
  estimatedHeapBytes,
  estimatedMapShellBytes,
  estimatedObjectShellBytes,
} from "@/stores/replica-memory/retained-value-size";
import {
  indexPinOf,
  indexRangeCache,
  type ArtifactIndexState,
  type ArtifactPinAnswer,
  type HeldIndexRange,
  type IndexCacheProtection,
  type IndexLevel,
  type IndexPin,
} from "./artifact-index-store";

export interface ArtifactIndexMemory {
  /** Everything the store and its released answers hold. */
  readonly heapBytes: number;
  /**
   * Of it, what the budget may take back: the ranges no covered range and no
   * reader's window overlaps, but for the rows readers anchor, and the
   * released answers no pin holds.
   */
  readonly cacheBytes: number;
  /** Of it, the pins. */
  readonly pinBytes: number;
}

export interface IndexMemoryMeasure extends ArtifactIndexMemory {
  /** Rows in the cached ranges: what the store's trim counts. */
  readonly cacheRows: number;
}

export interface IndexMemorySizer {
  /** A held range's bytes: its own fields and its rows. */
  rangeBytes(range: HeldIndexRange): number;
  /** What evicting `range` frees while `anchors` of its rows stay, each as a range of one row. */
  evictedBytes(range: HeldIndexRange, anchors: readonly number[]): number;
  measure(
    state: ArtifactIndexState,
    releasedAnswers: ReadonlyMap<string, ArtifactPinAnswer>,
    protection: IndexCacheProtection,
  ): IndexMemoryMeasure;
  /**
   * What forgetting the released `answer` kept for `artifactId` frees: its
   * entry, and whatever of the answer the id's pin does not hold too.
   */
  releasedAnswerBytes(
    state: ArtifactIndexState,
    artifactId: string,
    answer: ArtifactPinAnswer,
  ): number;
}

/** A `Map` entry's own share of its map, as `estimatedMapShellBytes` counts it. */
const MAP_ENTRY_BYTES = estimatedMapShellBytes(1) - estimatedMapShellBytes(0);
/** An element's slot in its array, as `estimatedArrayShellBytes` counts it. */
const ARRAY_SLOT_BYTES =
  estimatedArrayShellBytes(1) - estimatedArrayShellBytes(0);

/** An object's own properties and strings, without the objects it holds. */
function shellBytes(value: object): number {
  const entries = Object.values(value);
  let bytes = estimatedObjectShellBytes(entries.length);
  for (const entry of entries) {
    if (typeof entry === "string") bytes += estimatedHeapBytes(entry);
  }
  return bytes;
}

/** The objects an answer holds beside its own fields. */
function answerParts(answer: ArtifactPinAnswer): readonly (object | null)[] {
  switch (answer.state) {
    case "live":
      return [answer.row, answer.content];
    case "deleted":
      return [answer.marker];
    case "held":
    case "unknownId":
      return [];
  }
}

/** What `pin` holds: its answers, their parts and its retained content. */
function pinObjects(pin: IndexPin): ReadonlySet<object> {
  const held = new Set<object>();
  for (const answer of [pin.answer, pin.previous]) {
    if (answer === null) continue;
    held.add(answer);
    for (const part of answerParts(answer)) {
      if (part !== null) held.add(part);
    }
  }
  if (pin.retainedContent !== null) held.add(pin.retainedContent);
  return held;
}

function cachedSize<Value extends object>(
  sizes: WeakMap<Value, number>,
  value: Value,
  size: (value: Value) => number,
): number {
  let bytes = sizes.get(value);
  if (bytes === undefined) {
    bytes = size(value);
    sizes.set(value, bytes);
  }
  return bytes;
}

export function createIndexMemorySizer(): IndexMemorySizer {
  const heaps = new WeakMap<object, number>();
  const ranges = new WeakMap<HeldIndexRange, number>();
  const levels = new WeakMap<IndexLevel, number>();
  const pins = new WeakMap<IndexPin, number>();
  const answers = new WeakMap<ArtifactPinAnswer, number>();
  const records = new WeakMap<object, number>();

  const heapOf = (value: object): number =>
    cachedSize(heaps, value, estimatedHeapBytes);

  /** With its slot in its level's list, so evicting it frees exactly this. */
  const rangeBytes = (range: HeldIndexRange): number =>
    cachedSize(ranges, range, (held) => {
      let bytes =
        ARRAY_SLOT_BYTES +
        shellBytes(held) +
        estimatedArrayShellBytes(held.rows.length);
      for (const row of held.rows) bytes += heapOf(row);
      return bytes;
    });

  /** The range, less the one-row ranges its anchors stay as, from sizes already known. */
  const evictedBytes = (
    range: HeldIndexRange,
    anchors: readonly number[],
  ): number => {
    let bytes = rangeBytes(range);
    if (anchors.length === 0) return bytes;
    const anchorRange =
      ARRAY_SLOT_BYTES + shellBytes(range) + estimatedArrayShellBytes(1);
    for (const offset of anchors) {
      bytes -= anchorRange + heapOf(range.rows[offset - range.start]);
    }
    return bytes;
  };

  const levelBytes = (level: IndexLevel): number =>
    cachedSize(levels, level, (held) => {
      // The coverage is one of two shared constants: nothing of the level's.
      let bytes =
        shellBytes(held) + heapOf(held.key) + estimatedArrayShellBytes(0);
      for (const range of held.ranges) bytes += rangeBytes(range);
      return bytes;
    });

  /**
   * A pin's answer and its previous answer are often one object, and an
   * answer without its content shares the row it had: each object counts once.
   */
  const pinBytes = (pin: IndexPin): number =>
    cachedSize(pins, pin, (held) => {
      const counted = new Set<object>();
      let bytes = shellBytes(held);
      const part = (value: object | null): void => {
        if (value === null || counted.has(value)) return;
        counted.add(value);
        bytes += heapOf(value);
      };
      for (const answer of [held.answer, held.previous]) {
        if (answer === null || counted.has(answer)) continue;
        counted.add(answer);
        bytes += shellBytes(answer);
        for (const value of answerParts(answer)) part(value);
      }
      part(held.retainedContent);
      return bytes;
    });

  /** An answer alone, from the same part sizes its pin was counted with. */
  const answerBytes = (answer: ArtifactPinAnswer): number =>
    cachedSize(answers, answer, (held) => {
      let bytes = shellBytes(held);
      for (const value of answerParts(held)) {
        if (value !== null) bytes += heapOf(value);
      }
      return bytes;
    });

  const recordBytes = <Entry>(
    record: Readonly<Record<string, Entry>>,
    entryBytes: (entry: Entry) => number,
  ): number =>
    cachedSize(records, record, () => {
      const entries = Object.values(record);
      let bytes = estimatedObjectShellBytes(entries.length);
      for (const entry of entries) bytes += entryBytes(entry);
      return bytes;
    });

  const releasedAnswerBytes = (
    state: ArtifactIndexState,
    artifactId: string,
    answer: ArtifactPinAnswer,
  ): number => {
    const entry = MAP_ENTRY_BYTES + estimatedHeapBytes(artifactId);
    const pin = indexPinOf(state, artifactId);
    if (pin === null) return entry + answerBytes(answer);
    // A pin on the id again may hold this answer, or its row or content
    // under another answer: what the pin holds stays when the entry goes.
    const held = pinObjects(pin);
    if (held.has(answer)) return entry;
    let bytes = entry + shellBytes(answer);
    for (const part of answerParts(answer)) {
      if (part !== null && !held.has(part)) bytes += heapOf(part);
    }
    return bytes;
  };

  return {
    rangeBytes,
    evictedBytes,
    measure(state, releasedAnswers, protection) {
      const pinTotal = recordBytes(state.pins, pinBytes);
      let releasedTotal = estimatedMapShellBytes(0);
      for (const [artifactId, answer] of releasedAnswers) {
        releasedTotal += releasedAnswerBytes(state, artifactId, answer);
      }
      let cacheRows = 0;
      let cacheRowBytes = 0;
      for (const [canonicalKey, level] of Object.entries(state.levels)) {
        const kept = protection.get(canonicalKey);
        for (const range of level.ranges) {
          const cache = indexRangeCache(range, kept, evictedBytes);
          if (cache === null) continue;
          cacheRows += cache.rows;
          cacheRowBytes += cache.bytes;
        }
      }
      return {
        heapBytes:
          shellBytes(state) +
          recordBytes(state.levels, levelBytes) +
          pinTotal +
          releasedTotal,
        cacheBytes: cacheRowBytes + releasedTotal - estimatedMapShellBytes(0),
        pinBytes: pinTotal,
        cacheRows,
      };
    },
    releasedAnswerBytes,
  };
}
