import {
  TRANSCRIPT_RANGE_HELD_RECORDS_MAX,
  TRANSCRIPT_HELD_RECORD_ID_MAX_CHARS,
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
import type { RetainedValueSize } from "@/stores/replica-memory/retained-value-size";
import { jsonValuesEqual } from "@/lib/json-values-equal";

/** The single budget for bodies the transcript window does not own. */
export const RANGE_RECORD_CACHE_MAX_BYTES = 16 * 1024 * 1024;
export const RANGE_RECORD_FALLBACK_MAX = 256;

type RecordKind = TranscriptHeldRecord["kind"];
type Body = OpenMessage | OpenChatEvent;
export type WindowRecordLookup = (
  kind: RecordKind,
  id: string,
) => Body | undefined;

interface EntryFacts {
  readonly id: string;
  readonly tag: string;
  readonly turn: string | null;
  readonly order: number;
}

type CacheEntry =
  | (EntryFacts & { readonly kind: "message"; readonly record: OpenMessage })
  | (EntryFacts & { readonly kind: "event"; readonly record: OpenChatEvent });

interface Selection {
  readonly turns: ReadonlySet<string> | null;
}

interface Declaration {
  readonly order: number;
  /** The tag each record was declared at. The budget never prunes it. */
  readonly tags: ReadonlyMap<string, string>;
  readonly copies: Map<string, CacheEntry>;
}

/**
 * What an answer's omissions came to.
 *
 * `malformed`: no conforming host sends it. It omits a record its request did
 * not declare, omits a record it also serves or tags whole, repeats an id, or
 * places its omissions out of order. Its request stays declared, as for an
 * answer that never arrived.
 *
 * `refused`: every omission was declared, but a declared record is not held
 * at the tag the host named. `range` is the answer as served.
 */
export type RangeRestore =
  | {
      readonly kind: "restored" | "refused";
      readonly range: OpenChatRangeResponse;
    }
  | { readonly kind: "malformed" };

const NOTHING_DECLARED: ReadonlyMap<string, string> = new Map();

/**
 * Whether a conforming host could have sent `range`'s omissions: each one
 * declared by the request (unless `declared` is `null`), none also served or
 * tagged whole, no id twice, and positions in order within the complete
 * arrays.
 */
function omissionsAreWellFormed(
  range: OpenChatRangeResponse,
  declared: ReadonlyMap<string, string> | null,
): boolean {
  const ids = {
    message: new Set(range.messages.map(({ messageId }) => messageId)),
    event: new Set(range.events.map(({ eventId }) => eventId)),
  };
  const length = { message: range.messages.length, event: range.events.length };
  if (ids.message.size !== length.message || ids.event.size !== length.event)
    return false;
  const tagged = {
    message: range.recordTags?.messages ?? {},
    event: range.recordTags?.events ?? {},
  };
  const last = { message: -1, event: -1 };
  for (const { kind, id, index } of range.omitted ?? []) {
    if (
      (declared !== null && !declared.has(keyOf(kind, id))) ||
      Object.hasOwn(tagged[kind], id) ||
      ids[kind].has(id) ||
      index <= last[kind] ||
      index > length[kind]
    )
      return false;
    ids[kind].add(id);
    last[kind] = index;
    length[kind] += 1;
  }
  return true;
}

// The window can keep a content-equal copy across a seat.
function sameBody<T extends Body>(
  held: Body | undefined,
  served: T,
): held is T {
  return held !== undefined && jsonValuesEqual(held, served);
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

/** Only an exact tag named by the host can bring a cached body back into an answer. */
export function createRangeRecordCache(maxBytes: number) {
  const entries = new Map<string, CacheEntry>();
  const pending = new Map<string, Declaration>();
  // Cold reads still need send order to reject late whole records. They
  // allocate no copy map and never compete with a declaration for a pin.
  const undeclared = new Map<string, number>();
  const sizes = new WeakMap<Body, number>();
  // A response is restored before seating, but remembered against the resulting window.
  const orders = new WeakMap<OpenChatRangeResponse, number>();
  let nextOrder = 0;
  let line: number | null = null;

  function release(requestId: string): void {
    pending.delete(requestId);
    undeclared.delete(requestId);
  }

  function releaseAll(): void {
    pending.clear();
    undeclared.clear();
  }

  function selectLine(current: number | null): void {
    if (current === line) return;
    entries.clear();
    releaseAll();
    line = current;
  }

  function findHeld(key: string, tag: string): CacheEntry | undefined {
    const latest = entries.get(key);
    if (latest?.tag === tag) return latest;
    for (const { copies } of pending.values()) {
      const pinned = copies.get(key);
      if (pinned?.tag === tag) return pinned;
    }
    return undefined;
  }

  function sizeOf(record: Body): number {
    const known = sizes.get(record);
    if (known !== undefined) return known;
    const bytes = recordByteLength(record);
    sizes.set(record, bytes);
    return bytes;
  }

  function settle(windowRecord: WindowRecordLookup): RetainedValueSize {
    // A superseded body may live only in a request. Count each object once,
    // giving pins priority if a window eviction transfers ownership here.
    const retained = new Set<Body>();
    let bytes = 0;
    function fits(entry: CacheEntry): boolean {
      const { kind, id, record } = entry;
      if (retained.has(record) || windowRecord(kind, id) === record)
        return true;
      const size = sizeOf(record);
      if (bytes + size > maxBytes) return false;
      retained.add(record);
      bytes += size;
      return true;
    }
    for (const { copies } of pending.values()) {
      for (const [key, entry] of copies) {
        if (!fits(entry)) copies.delete(key);
      }
    }
    for (const entry of [...entries.values()].reverse()) {
      if (!fits(entry)) entries.delete(keyOf(entry.kind, entry.id));
    }
    return { rawBytes: bytes, estimatedHeapBytes: bytes };
  }

  function remember(
    range: OpenChatRangeResponse,
    current: number | null,
    windowRecord: WindowRecordLookup,
  ): void {
    selectLine(current);
    const tags = range.recordTags;
    if (current === null || tags === undefined) return;
    const order = orders.get(range) ?? ++nextOrder;
    const steered = steeredTurns(range.messages);
    function put(entry: CacheEntry, held: Body | undefined): void {
      const { kind, id, record } = entry;
      if (!id.length || id.length > TRANSCRIPT_HELD_RECORD_ID_MAX_CHARS) return;
      const key = keyOf(kind, id);
      const previous = entries.get(key);
      // Tags are opaque. A discarded answer cannot displace the window's
      // copy, and the send order breaks ties outside the window.
      if (
        previous !== undefined &&
        (previous.order > order ||
          (previous.record === held && held !== record))
      )
        return;
      entries.delete(key);
      if (previous?.tag === entry.tag && held !== record) {
        entries.set(key, { ...previous, order });
        return;
      }
      Object.freeze(record);
      entries.set(key, entry);
    }
    for (const message of range.messages) {
      const id = message.messageId;
      if (!Object.hasOwn(tags.messages, id)) continue;
      const held = windowRecord("message", id);
      const record = sameBody(held, message) ? held : message;
      put(
        {
          kind: "message",
          id,
          record,
          order,
          tag: tags.messages[id],
          turn:
            message.role === "assistant"
              ? assistantTurnKey(message)
              : (steered.get(id) ?? null),
        },
        held,
      );
    }
    for (const event of range.events) {
      const id = event.eventId;
      if (!Object.hasOwn(tags.events, id)) continue;
      const held = windowRecord("event", id);
      const record = sameBody(held, event) ? held : event;
      put(
        {
          kind: "event",
          id,
          record,
          order,
          tag: tags.events[id],
          turn: typeof event.turnId === "string" ? event.turnId : null,
        },
        held,
      );
    }
    settle(windowRecord);
  }

  function declare(
    requestId: string,
    current: number | null,
    { turns }: Selection,
  ): readonly TranscriptHeldRecord[] {
    selectLine(current);
    if (current === null || pending.size >= MAX_OUTSTANDING_HYDRATION_REQUESTS)
      return [];
    const candidates = [...entries.values()];
    // A declared record saves its body, so the largest go first.
    const chosen = (
      turns === null
        ? candidates
        : candidates.filter(
            (entry) => entry.turn !== null && turns.has(entry.turn),
          )
    )
      .sort((a, b) => sizeOf(b.record) - sizeOf(a.record))
      .slice(
        0,
        turns === null
          ? RANGE_RECORD_FALLBACK_MAX
          : TRANSCRIPT_RANGE_HELD_RECORDS_MAX,
      );
    if (chosen.length === 0) {
      if (undeclared.size < MAX_OUTSTANDING_HYDRATION_REQUESTS)
        undeclared.set(requestId, ++nextOrder);
      return [];
    }
    pending.set(requestId, {
      order: ++nextOrder,
      tags: new Map(
        chosen.map((entry) => [keyOf(entry.kind, entry.id), entry.tag]),
      ),
      copies: new Map(
        chosen.map((entry) => [keyOf(entry.kind, entry.id), entry]),
      ),
    });
    return chosen.map(({ kind, id, tag }) => ({ kind, id, tag }));
  }

  /**
   * `declared`: the tags the request named, or `null` once the ledger has let
   * it go, when any exact holder may restore it.
   */
  function rebuild(
    range: OpenChatRangeResponse,
    declared: ReadonlyMap<string, string> | null,
  ): RangeRestore {
    const omitted = range.omitted ?? [];
    if (omitted.length === 0) return { kind: "restored", range };
    // Shape before content: a copy the cache cannot supply must not change
    // how the rest of the answer reads.
    if (!omissionsAreWellFormed(range, declared)) return { kind: "malformed" };
    const messages = [...range.messages];
    const events = [...range.events];
    for (const { kind, id, tag, index } of omitted) {
      const key = keyOf(kind, id);
      const copy =
        declared === null || declared.get(key) === tag
          ? findHeld(key, tag)
          : undefined;
      if (copy === undefined) return { kind: "refused", range };
      if (copy.kind === "message") messages.splice(index, 0, copy.record);
      else events.splice(index, 0, copy.record);
    }
    const { omitted: _omitted, ...served } = range;
    return { kind: "restored", range: { ...served, messages, events } };
  }

  function restore(range: OpenChatRangeResponse): RangeRestore {
    const { requestId } = range;
    const declaration = pending.get(requestId);
    const declared =
      declaration?.tags ??
      (undeclared.has(requestId) ? NOTHING_DECLARED : null);
    const result = rebuild(range, declared);
    if (result.kind === "malformed") return result;
    if (result.kind === "restored")
      orders.set(
        result.range,
        declaration?.order ?? undeclared.get(requestId) ?? 0,
      );
    release(requestId);
    return result;
  }

  return {
    declare,
    remember,
    settle,
    restore,
    release,
    releaseAll,
    clear: (): void => selectLine(null),
  };
}
