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
import type { OrdinalRange } from "@/stores/chats/transcript-window";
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
  readonly deadline: number;
}

interface Declaration {
  readonly deadline: number;
  readonly order: number;
  readonly copies: Map<string, CacheEntry>;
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
  const sizes = new WeakMap<Body, number>();
  // A response is restored before seating, but remembered against the resulting window.
  const orders = new WeakMap<OpenChatRangeResponse, number>();
  let nextOrder = 0;
  let line: number | null = null;

  function selectLine(current: number | null): void {
    if (current === line) return;
    entries.clear();
    pending.clear();
    line = current;
  }

  function expire(now: number): void {
    for (const [id, request] of pending) {
      if (request.deadline <= now) pending.delete(id);
    }
  }

  function sizeOf(record: Body): number {
    const known = sizes.get(record);
    if (known !== undefined) return known;
    const bytes = recordByteLength(record);
    sizes.set(record, bytes);
    return bytes;
  }

  function settle(
    windowRecord: WindowRecordLookup,
    now: number,
  ): RetainedValueSize {
    expire(now);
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
    settle(windowRecord, performance.now());
  }

  function declare(
    requestId: string,
    current: number | null,
    { turns, deadline }: Selection,
  ): readonly TranscriptHeldRecord[] {
    selectLine(current);
    const now = performance.now();
    expire(now);
    if (current === null || deadline <= now) return [];
    const candidates = [...entries.values()];
    const chosen =
      turns === null
        ? candidates
            .sort((a, b) => sizeOf(b.record) - sizeOf(a.record))
            .slice(0, RANGE_RECORD_FALLBACK_MAX)
        : candidates
            .reverse()
            .filter((entry) => entry.turn !== null && turns.has(entry.turn))
            .sort(
              (a, b) => Number(a.kind === "event") - Number(b.kind === "event"),
            )
            .slice(0, TRANSCRIPT_RANGE_HELD_RECORDS_MAX);
    pending.set(requestId, {
      deadline,
      order: ++nextOrder,
      copies: new Map(
        chosen.map((entry) => [keyOf(entry.kind, entry.id), entry]),
      ),
    });
    for (const id of pending.keys()) {
      if (pending.size <= MAX_OUTSTANDING_HYDRATION_REQUESTS) break;
      pending.delete(id);
    }
    return chosen.map(({ kind, id, tag }) => ({ kind, id, tag }));
  }

  function refuse(copies: Iterable<TranscriptHeldRecord>): null {
    for (const { kind, id, tag } of copies) {
      const key = keyOf(kind, id);
      if (entries.get(key)?.tag === tag) entries.delete(key);
    }
    return null;
  }

  function restore(range: OpenChatRangeResponse): OpenChatRangeResponse | null {
    expire(performance.now());
    const request = pending.get(range.requestId);
    pending.delete(range.requestId);
    orders.set(range, request?.order ?? 0);
    const omitted = range.omitted ?? [];
    if (omitted.length === 0) return range;
    if (request === undefined) return refuse(omitted);
    const { copies } = request;
    const messages = [...range.messages];
    const events = [...range.events];

    const last = { message: -1, event: -1 };
    for (const { kind, id, tag, index } of omitted) {
      const copy = copies.get(keyOf(kind, id));
      if (copy?.tag !== tag || index <= last[kind])
        return refuse(copies.values());
      last[kind] = index;
      if (copy.kind === "message") {
        if (index > messages.length) return refuse(copies.values());
        messages.splice(index, 0, copy.record);
      } else {
        if (index > events.length) return refuse(copies.values());
        events.splice(index, 0, copy.record);
      }
    }
    if (
      new Set(messages.map((record) => record.messageId)).size !==
        messages.length ||
      new Set(events.map((record) => record.eventId)).size !== events.length
    )
      return refuse(copies.values());
    const { omitted: _omitted, ...served } = range;
    return { ...served, messages, events };
  }

  return {
    declare: (
      id: string,
      minor: number | null,
      selection: Selection | DeclarationReach,
    ) =>
      declare(
        id,
        minor,
        "deadline" in selection
          ? selection
          : {
              turns: selection.kind === "turns" ? selection.turns : null,
              deadline: Number.POSITIVE_INFINITY,
            },
      ),
    remember: (
      range: OpenChatRangeResponse,
      minor: number | null,
      lookup: WindowRecordLookup | OrdinalRange | null,
    ) =>
      remember(
        range,
        minor,
        typeof lookup === "function" ? lookup : () => undefined,
      ),
    settle: (lookup: WindowRecordLookup, now: number | RequiredRecords) =>
      settle(lookup, typeof now === "number" ? now : performance.now()),
    release: (id: string): void => {
      pending.delete(id);
    },
    restore,
    releaseAll: (): void => pending.clear(),
    clear: (): void => selectLine(null),
  };
}

export const RANGE_RECORD_CACHE_MIN_BYTES = RANGE_RECORD_CACHE_MAX_BYTES;
type DeclarationReach =
  | { readonly kind: "turns"; readonly turns: ReadonlySet<string> }
  | { readonly kind: "ordinals"; readonly range: OrdinalRange };
interface RequiredRecords {
  readonly turns: ReadonlySet<string>;
  readonly ordinals: ReadonlySet<number>;
}
