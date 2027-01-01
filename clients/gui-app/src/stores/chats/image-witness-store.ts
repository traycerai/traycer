import type { ImageResolutionEntry } from "@traycer/protocol/persistence/epic/messages";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import {
  retainedValueSize,
  type RetainedValueSize,
} from "@/stores/replica-memory/retained-value-size";

import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";

/**
 * # Witnessed image-resolution writes: the evidence rule 2 compares
 *
 * Image updates can tie on blocksVersion. Record each image_resolution.updated
 * in receipt order even without a held copy, so a later first hydration
 * can be ordered against other copies.
 *
 * ## Stamps are exact on apply, inferred on seat - and an inference must be
 * unique
 *
 * Applied writes get their exact sequence. For a served copy, infer it
 * only from a unique retained match for that message and source. With
 * X, Y, X the first X could predate Y. Guessing the latest X could
 * reverse the comparison and override evidence from other sources.
 *
 * ## The sequence counter is monotonic for the store's life and NEVER resets
 *
 * Invalidation and record resets clear occurrences. A held stamp alone
 * cannot order a served copy. Never reuse sequence numbers across resets,
 * or old stamps could match new writes. Captures and resets use the same
 * counter so lineageFloor can distinguish copies from before replacement.
 *
 * ## Bounded globally, truncation observable
 *
 * Evict oldest first across all sources. Busy sources need enough history
 * to cover writes while bulk reads are outstanding. A per-source cap could
 * change verdicts during a burst. Bounded truncation history distinguishes
 * evicted evidence from unseen writes for diagnostics only.
 */
const MAX_WITNESS_OCCURRENCES = 512;
// Diagnostic-only history must not outgrow the bounded witness stream itself.
const MAX_TRUNCATED_SOURCE_KEYS = MAX_WITNESS_OCCURRENCES;

interface WitnessOccurrence {
  readonly key: string;
  readonly seq: number;
  readonly entry: ImageResolutionEntry;
}

/** Client-local, per-copy metadata - stamps follow the OBJECT, not the id. */
interface HeldCopyEvidence {
  /** Applied/inferred witness sequence per `canonicalSource`. 0 = none. */
  readonly stamps: Map<string, number>;
  /** Where in the store's event order this copy was captured (seated). */
  readonly capturedAt: number;
}

function occurrenceKey(messageId: string, canonicalSource: string): string {
  return `${messageId}\u0000${canonicalSource}`;
}

/**
 * Witness matching and source comparisons must agree on content.
 * canonicalSource is part of the key, so exclude it here.
 */
export function imageResolutionEntriesEqual(
  left: ImageResolutionEntry,
  right: ImageResolutionEntry,
): boolean {
  return (
    left.state === right.state &&
    left.attachmentHash === right.attachmentHash &&
    left.mediaType === right.mediaType &&
    left.width === right.width &&
    left.height === right.height &&
    left.source === right.source
  );
}

export interface ImageWitnessStore {
  /**
   * Record one witnessed `image_resolution.updated` write. Returns the
   * sequence to stamp rewritten copies with. Called for EVERY frame - held,
   * unheld, live-arm or unreachable-row alike.
   */
  readonly record: (messageId: string, entry: ImageResolutionEntry) => number;
  /**
   * The served side's inferred stamp for one entry: its unique content match
   * among this record+source's retained occurrences. `null` when unwitnessed
   * OR ambiguous - both are "no evidence", per the doc above.
   */
  readonly servedStamp: (
    messageId: string,
    entry: ImageResolutionEntry,
  ) => number | null;
  /** The held copy's stamp for one source. 0 = no rule-2 evidence. */
  readonly heldStamp: (copy: OpenMessage, canonicalSource: string) => number;
  /**
   * After rewriteWindowMessage, stamp the live and ledger copies with
   * the applied write's exact sequence.
   */
  readonly stampRewrittenCopies: (
    window: TranscriptWindow,
    messageId: string,
    canonicalSource: string,
    seq: number,
  ) => void;
  /**
   * Local rewrites replace the object. Carry its capture time and any
   * source stamps or updating one image would lose evidence about others,
   * preventing comparisons across sources.
   */
  readonly carryRewrittenCopy: (
    previous: OpenMessage,
    next: OpenMessage,
  ) => void;
  /**
   * Capture a served assistant copy for rule 3 and stamp unique source
   * matches only. Preserve any evidence already on a retained object.
   */
  readonly stampSeatedCopy: (copy: OpenMessage) => void;
  /**
   * A held copy a seat keeps in place of a content-equal serve takes the
   * evidence that serve would have taken: its own is dropped here, and the
   * seat's {@link stampSeatedCopy} then captures it afresh.
   */
  readonly reseatHeldCopy: (copy: OpenMessage) => void;
  /** The copy's capture moment; 0 for an object this store never saw seat. */
  readonly capturedAt: (copy: OpenMessage) => number;
  /**
   * Per-record reset on an authoritative snapshot serve: clears the record's
   * occurrences and moves its lineage floor. NOT called for `updated` index
   * entries (an image write's own `updated` must leave its witness standing)
   * and NOT at range seats (they stamp instead).
   */
  readonly resetServedRecord: (messageId: string) => void;
  /**
   * Superset evidence (rule 3) predating this moment is directionless: the
   * later of the record's last snapshot-served reset and the store-wide
   * rebuild invalidation.
   */
  readonly lineageFloor: (messageId: string) => number;
  /**
   * Rebuild authority invalidates ALL lineage evidence - entries cleared,
   * counter untouched. Safe only because the rebuild supersede guarantees no
   * pre-rebuild-framed answer ever seats afterward.
   */
  readonly invalidateAll: () => void;
  /** Sources whose oldest occurrences the global bound evicted. Diagnostics. */
  readonly truncatedSources: () => ReadonlySet<string>;
  /** Incremental charge for the private occurrence, reset, and diagnostic tables. */
  readonly retainedSize: () => RetainedValueSize;
  readonly setRetainedSizeListener: (
    listener: ((size: RetainedValueSize) => void) | null,
  ) => void;
}

export function createImageWitnessStore(): ImageWitnessStore {
  let seq = 0;
  /** Receipt order; oldest first, evicted first. */
  let occurrences: WitnessOccurrence[] = [];
  let occurrenceSizes: RetainedValueSize[] = [];
  const heldEvidence = new WeakMap<OpenMessage, HeldCopyEvidence>();
  const resetFloors = new Map<string, number>();
  let invalidationFloor = 0;
  const truncated = new Set<string>();
  let rawBytes = 0;
  let estimatedHeapBytes = 0;
  let retainedSizeListener: ((size: RetainedValueSize) => void) | null = null;
  const retainedSize = (): RetainedValueSize => ({
    rawBytes,
    estimatedHeapBytes,
  });
  const notifySize = (): void => retainedSizeListener?.(retainedSize());
  const adjustOccurrence = (
    size: RetainedValueSize,
    direction: 1 | -1,
  ): void => {
    rawBytes += direction * (size.rawBytes + 1);
    estimatedHeapBytes += direction * (size.estimatedHeapBytes + 16);
  };
  const adjustKey = (key: string, direction: 1 | -1): void => {
    const size = retainedValueSize(key);
    rawBytes += direction * (size.rawBytes + 1);
    estimatedHeapBytes += direction * (size.estimatedHeapBytes + 48);
  };

  const occurrencesFor = (key: string): WitnessOccurrence[] =>
    occurrences.filter((occurrence) => occurrence.key === key);

  const uniqueMatch = (
    key: string,
    entry: ImageResolutionEntry,
  ): number | null => {
    let match: number | null = null;
    for (const occurrence of occurrencesFor(key)) {
      if (!imageResolutionEntriesEqual(occurrence.entry, entry)) continue;
      if (match !== null) return null;
      match = occurrence.seq;
    }
    return match;
  };

  const evidenceFor = (copy: OpenMessage): HeldCopyEvidence | undefined =>
    heldEvidence.get(copy);

  return {
    record: (messageId, entry) => {
      seq += 1;
      const occurrence = {
        key: occurrenceKey(messageId, entry.canonicalSource),
        seq,
        entry,
      };
      occurrences.push(occurrence);
      const occurrenceSize = retainedValueSize(occurrence);
      occurrenceSizes.push(occurrenceSize);
      adjustOccurrence(occurrenceSize, 1);
      if (occurrences.length > MAX_WITNESS_OCCURRENCES) {
        const evicted = occurrences.shift();
        const evictedSize = occurrenceSizes.shift();
        if (evictedSize !== undefined) adjustOccurrence(evictedSize, -1);
        if (evicted !== undefined) {
          // Refresh recency when one source truncates again. This set is only
          // diagnostic evidence; no matching or ordering decision reads it.
          if (truncated.delete(evicted.key)) adjustKey(evicted.key, -1);
          truncated.add(evicted.key);
          adjustKey(evicted.key, 1);
          if (truncated.size > MAX_TRUNCATED_SOURCE_KEYS) {
            const oldest = truncated.values().next();
            if (!oldest.done && truncated.delete(oldest.value)) {
              adjustKey(oldest.value, -1);
            }
          }
        }
      }
      notifySize();
      return seq;
    },
    servedStamp: (messageId, entry) =>
      uniqueMatch(occurrenceKey(messageId, entry.canonicalSource), entry),
    heldStamp: (copy, canonicalSource) =>
      evidenceFor(copy)?.stamps.get(canonicalSource) ?? 0,
    stampRewrittenCopies: (window, messageId, canonicalSource, applied) => {
      const stamp = (message: OpenMessage): void => {
        if (message.messageId !== messageId) return;
        const existing = heldEvidence.get(message);
        if (existing !== undefined) {
          existing.stamps.set(canonicalSource, applied);
          return;
        }
        heldEvidence.set(message, {
          stamps: new Map([[canonicalSource, applied]]),
          // Without inherited evidence, the write itself is the freshest
          // known capture time.
          capturedAt: applied,
        });
      };
      for (const message of window.liveMessages) stamp(message);
      // Fresh and stale spans share one ledger copy.
      const entry = window.records.messages.get(messageId);
      if (entry !== undefined) stamp(entry.record);
    },
    carryRewrittenCopy: (previous, next) => {
      if (previous === next) return;
      const evidence = heldEvidence.get(previous);
      if (evidence === undefined) return;
      // A COPY of the stamps, not an alias: the discarded object can still be
      // read transiently, and the two must not share mutation from here on.
      heldEvidence.set(next, {
        stamps: new Map(evidence.stamps),
        capturedAt: evidence.capturedAt,
      });
    },
    stampSeatedCopy: (copy) => {
      if (heldEvidence.has(copy)) return;
      if (copy.role !== "assistant") return;
      seq += 1;
      const stamps = new Map<string, number>();
      for (const entry of copy.imageResolutions) {
        const match = uniqueMatch(
          occurrenceKey(copy.messageId, entry.canonicalSource),
          entry,
        );
        if (match !== null) stamps.set(entry.canonicalSource, match);
      }
      heldEvidence.set(copy, { stamps, capturedAt: seq });
    },
    reseatHeldCopy: (copy) => {
      heldEvidence.delete(copy);
    },
    capturedAt: (copy) => evidenceFor(copy)?.capturedAt ?? 0,
    resetServedRecord: (messageId) => {
      seq += 1;
      if (!resetFloors.has(messageId)) adjustKey(messageId, 1);
      resetFloors.set(messageId, seq);
      const prefix = `${messageId}\u0000`;
      const kept: WitnessOccurrence[] = [];
      const keptSizes: RetainedValueSize[] = [];
      occurrences.forEach((occurrence, index) => {
        const size = occurrenceSizes[index];
        if (occurrence.key.startsWith(prefix)) {
          adjustOccurrence(size, -1);
        } else {
          kept.push(occurrence);
          keptSizes.push(size);
        }
      });
      occurrences = kept;
      occurrenceSizes = keptSizes;
      notifySize();
    },
    lineageFloor: (messageId) =>
      Math.max(resetFloors.get(messageId) ?? 0, invalidationFloor),
    invalidateAll: () => {
      seq += 1;
      invalidationFloor = seq;
      for (const size of occurrenceSizes) adjustOccurrence(size, -1);
      for (const key of resetFloors.keys()) adjustKey(key, -1);
      occurrences = [];
      occurrenceSizes = [];
      resetFloors.clear();
      notifySize();
    },
    truncatedSources: () => truncated,
    retainedSize,
    setRetainedSizeListener: (listener) => {
      retainedSizeListener = listener;
    },
  };
}
