import {
  TRANSCRIPT_RANGE_HELD_RECORDS_MAX,
  type OpenChatRangeResponse,
  type TranscriptHeldRecord,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type {
  OpenChatEvent,
  OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { recordByteLength } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import { assistantTurnKey } from "@traycer/protocol/persistence/chat-transcript/fork-boundary";
import { MAX_OUTSTANDING_HYDRATION_REQUESTS } from "@/stores/chats/recovery-ledger";
import type { OrdinalRange } from "@/stores/chats/transcript-window";
import type { RetainedValueSize } from "@/stores/replica-memory/retained-value-size";

/**
 * The bytes the cache may hold that the window does not, unless a pinned
 * record alone is larger: a declared record must survive until its answer.
 * Records of a turn a required row lies in are kept beyond it.
 */
export const RANGE_RECORD_CACHE_MIN_BYTES = 16 * 1024 * 1024;

/**
 * The most records a request whose rows no index names declares when no
 * earlier request asked for its ordinals: a miss stays about 25 KB.
 */
export const RANGE_RECORD_FALLBACK_MAX = 256;

type RecordKind = TranscriptHeldRecord["kind"];

interface EntryFacts {
  readonly id: string;
  readonly tag: string;
  /** The turn whose rows render from the record, or `null` for none. */
  readonly turn: string | null;
  /** The ordinals the requests whose answers carried the record asked for. */
  readonly askedAt: Set<number>;
}

type CacheEntry =
  | (EntryFacts & { readonly kind: "message"; readonly record: OpenMessage })
  | (EntryFacts & { readonly kind: "event"; readonly record: OpenChatEvent });

/**
 * What a request reaches: the settled turns of its rows, or - while no index
 * names them - only the ordinals it asks for.
 */
export type DeclarationReach =
  | { readonly kind: "turns"; readonly turns: ReadonlySet<string> }
  | { readonly kind: "ordinals"; readonly range: OrdinalRange };

/**
 * The rows a surface requires - a saved, held or visible row, a question, a
 * jump or a Find result. Every record of a turn one lies in stays cached
 * while it does, whatever the turn's size.
 */
export interface RequiredRecords {
  /** The settled turns the current index names at required rows. */
  readonly turns: ReadonlySet<string>;
  /** Required ordinals, matched against the ordinals records were asked at. */
  readonly ordinals: ReadonlySet<number>;
}

/** The record the window holds for an id, of either kind, if any. */
export type WindowRecordLookup = (
  kind: RecordKind,
  id: string,
) => OpenMessage | OpenChatEvent | undefined;

/**
 * Records `chat.subscribe@1.59` answers served whole, each at its tag, so a
 * later `loadRange` can declare them and the host can leave their bodies out
 * (the rules are on `TRANSCRIPT_RANGE_HELD_RECORDS_MAX`).
 *
 * Kept outside the rendering ledger: nothing here is drawn, fenced or trusted
 * as current. A record only ever goes back into an answer, and only where the
 * host named its exact tag as still current.
 */
export interface RangeRecordCache {
  /**
   * Keep each tagged record an answer served whole, whatever becomes of the
   * answer. `line` is the negotiated minor it arrived on, `null` below 1.59;
   * `asked` the ordinals its request asked for, `null` when unknown.
   */
  readonly remember: (
    range: OpenChatRangeResponse,
    line: number | null,
    asked: OrdinalRange | null,
  ) => void;
  /**
   * The records to declare for a request, pinned under its id until
   * {@link RangeRecordCache.release}; empty off the line it holds. For named
   * rows, the records of the turns they reach. For unnamed ones, the records
   * earlier answers brought to requests for the same ordinals - a shifted
   * ordinal costs only a miss - and with none, the largest records.
   */
  readonly declare: (
    requestId: string,
    line: number | null,
    reach: DeclarationReach,
  ) => readonly TranscriptHeldRecord[];
  /**
   * The answer with each omission put back, in the host's order, as a fresh
   * object over the exact tagged copy; `null` when a copy is gone or the
   * omissions are malformed. An answer that omitted nothing is returned as is.
   */
  readonly restore: (
    range: OpenChatRangeResponse,
  ) => OpenChatRangeResponse | null;
  readonly release: (requestId: string) => void;
  /**
   * Drop records the window does not hold, oldest first, until the rest fits,
   * keeping pinned and required ones; the size of what it then holds alone.
   */
  readonly settle: (
    windowRecord: WindowRecordLookup,
    required: RequiredRecords,
  ) => RetainedValueSize;
  readonly clear: () => void;
}

function keyOf(kind: RecordKind, id: string): string {
  return `${kind}:${id}`;
}

/**
 * The turn a user record's row belongs to: the turn whose steer block names
 * it, among the assistant records the same answer serves.
 */
function steeredTurns(
  messages: readonly OpenMessage[],
): ReadonlyMap<string, string> {
  const turns = new Map<string, string>();
  for (const record of messages) {
    if (record.role !== "assistant") continue;
    for (const block of record.blocks) {
      if (block.type === "steer")
        turns.set(block.messageId, assistantTurnKey(record));
    }
  }
  return turns;
}

/** `minBytes`: {@link RANGE_RECORD_CACHE_MIN_BYTES}, smaller in tests. */
export function createRangeRecordCache(minBytes: number): RangeRecordCache {
  /** Oldest use first. */
  const entries = new Map<string, CacheEntry>();
  /** Pins per request, oldest request first. */
  const pins = new Map<string, ReadonlyMap<string, CacheEntry>>();
  const sizes = new WeakMap<CacheEntry, number>();
  /** A restored message's own original, so it counts as the same record. */
  const originals = new WeakMap<object, object>();
  let line: number | null = null;

  const sizeOf = (entry: CacheEntry): number => {
    const known = sizes.get(entry);
    if (known !== undefined) return known;
    const bytes = recordByteLength(entry.record);
    sizes.set(entry, bytes);
    return bytes;
  };

  const touch = (entry: CacheEntry): void => {
    const key = keyOf(entry.kind, entry.id);
    entries.delete(key);
    entries.set(key, entry);
  };

  const put = (entry: CacheEntry): void => {
    const held = entries.get(keyOf(entry.kind, entry.id));
    // The same tag is the same record: keep the object the window may share.
    const kept = held?.tag === entry.tag ? held : entry;
    for (const ordinal of [...(held?.askedAt ?? []), ...entry.askedAt])
      kept.askedAt.add(ordinal);
    touch(kept);
  };

  return {
    remember: (range, arrivedOn, asked) => {
      const tags = range.recordTags;
      if (arrivedOn === null || tags === undefined) return;
      if (line !== arrivedOn) {
        entries.clear();
        pins.clear();
        line = arrivedOn;
      }
      const askedAt = new Set<number>();
      if (asked !== null) {
        for (
          let ordinal = asked.fromOrdinal;
          ordinal < asked.toOrdinal;
          ordinal += 1
        )
          askedAt.add(ordinal);
      }
      const steered = steeredTurns(range.messages);
      const messageTags = new Map(Object.entries(tags.messages));
      const eventTags = new Map(Object.entries(tags.events));
      for (const record of range.messages) {
        const tag = messageTags.get(record.messageId);
        if (tag === undefined) continue;
        put({
          kind: "message",
          id: record.messageId,
          tag,
          turn:
            record.role === "assistant"
              ? assistantTurnKey(record)
              : (steered.get(record.messageId) ?? null),
          askedAt: new Set(askedAt),
          record,
        });
      }
      for (const record of range.events) {
        const tag = eventTags.get(record.eventId);
        if (tag === undefined) continue;
        put({
          kind: "event",
          id: record.eventId,
          tag,
          turn: typeof record.turnId === "string" ? record.turnId : null,
          askedAt: new Set(askedAt),
          record,
        });
      }
    },
    declare: (requestId, current, reach) => {
      if (current === null || current !== line) return [];
      const matched = [...entries.values()]
        .filter((entry) =>
          reach.kind === "turns"
            ? entry.turn !== null && reach.turns.has(entry.turn)
            : [...entry.askedAt].some(
                (ordinal) =>
                  ordinal >= reach.range.fromOrdinal &&
                  ordinal < reach.range.toOrdinal,
              ),
        )
        .reverse();
      // Messages first - a turn's body is in its messages, and a long turn
      // can carry more events than the bound allows - each kind most
      // recently used first. Unnamed rows no earlier request asked for: the
      // largest records, few enough that a miss stays small.
      const chosen = (
        matched.length === 0 && reach.kind === "ordinals"
          ? [...entries.values()]
              .sort((a, b) => sizeOf(b) - sizeOf(a))
              .slice(0, RANGE_RECORD_FALLBACK_MAX)
          : [
              ...matched.filter((entry) => entry.kind === "message"),
              ...matched.filter((entry) => entry.kind === "event"),
            ]
      ).slice(0, TRANSCRIPT_RANGE_HELD_RECORDS_MAX);
      if (chosen.length === 0) return [];
      pins.set(
        requestId,
        new Map(chosen.map((entry) => [keyOf(entry.kind, entry.id), entry])),
      );
      for (const requestKey of pins.keys()) {
        if (pins.size <= MAX_OUTSTANDING_HYDRATION_REQUESTS) break;
        pins.delete(requestKey);
      }
      return chosen.map(({ kind, id, tag }) => ({ kind, id, tag }));
    },
    restore: (range) => {
      const omitted = range.omitted ?? [];
      if (omitted.length === 0) return range;
      const messages = [...range.messages];
      const events = [...range.events];
      const last = { message: -1, event: -1 };
      for (const entry of omitted) {
        const key = keyOf(entry.kind, entry.id);
        const copy = [
          pins.get(range.requestId)?.get(key),
          entries.get(key),
        ].find((candidate) => candidate?.tag === entry.tag);
        if (copy === undefined || entry.index <= last[entry.kind]) return null;
        last[entry.kind] = entry.index;
        touch(copy);
        if (copy.kind === "message") {
          if (entry.index > messages.length) return null;
          // A fresh object per answer: image evidence is keyed by the record
          // object, and each seat must stamp its own.
          const restored = { ...copy.record };
          originals.set(restored, copy.record);
          messages.splice(entry.index, 0, restored);
        } else {
          if (entry.index > events.length) return null;
          events.splice(entry.index, 0, copy.record);
        }
      }
      const { omitted: _omitted, ...served } = range;
      return { ...served, messages, events };
    },
    release: (requestId) => {
      pins.delete(requestId);
    },
    settle: (windowRecord, required) => {
      const pinned = new Set<CacheEntry>();
      for (const pinSet of pins.values()) {
        for (const entry of pinSet.values()) pinned.add(entry);
      }
      let cap = minBytes;
      for (const entry of pinned) cap = Math.max(cap, sizeOf(entry));
      const kept = (entry: CacheEntry): boolean =>
        pinned.has(entry) ||
        (entry.turn !== null && required.turns.has(entry.turn)) ||
        [...entry.askedAt].some((ordinal) => required.ordinals.has(ordinal));
      const alone = [...entries.values()].filter((entry) => {
        const held = windowRecord(entry.kind, entry.id);
        return (
          held === undefined ||
          (held !== entry.record && originals.get(held) !== entry.record)
        );
      });
      let bytes = 0;
      for (const entry of alone) bytes += sizeOf(entry);
      for (const entry of alone) {
        if (bytes <= cap) break;
        if (kept(entry)) continue;
        entries.delete(keyOf(entry.kind, entry.id));
        bytes -= sizeOf(entry);
      }
      return { rawBytes: bytes, estimatedHeapBytes: bytes };
    },
    clear: () => {
      entries.clear();
      pins.clear();
      line = null;
    },
  };
}
