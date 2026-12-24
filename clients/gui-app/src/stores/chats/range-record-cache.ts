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
import { CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES } from "@/stores/replica-memory/chat-window-budget";
import type { RecordLedger } from "@/stores/chats/transcript-window";
import type { RetainedValueSize } from "@/stores/replica-memory/retained-value-size";
import { jsonValuesEqual } from "@/lib/json-values-equal";

/** The budget for bodies the cache holds that the transcript window does not. */
export const RANGE_RECORD_CACHE_MAX_BYTES = 16 * 1024 * 1024;
/** What a read declares when the index does not yet name its rows' turns. */
export const RANGE_RECORD_FALLBACK_MAX = 256;

type RecordKind = TranscriptHeldRecord["kind"];
type Body = OpenMessage | OpenChatEvent;

interface CopyFacts {
  readonly id: string;
  readonly tag: string;
  /** The turn whose rows the record belongs to. */
  readonly turn: string | null;
}

type ServedCopy = CopyFacts &
  (
    | { readonly kind: "message"; readonly record: OpenMessage }
    | { readonly kind: "event"; readonly record: OpenChatEvent }
  );

/** A body an answer served whole at `tag`, and its size. */
export type HeldCopy = ServedCopy & { readonly bytes: number };

type PinnedCopy = Pick<HeldCopy, "kind" | "id" | "record" | "bytes">;

/** Records something other than the cache keeps in memory. */
export interface PinnedRecords {
  readonly copies: ReadonlyMap<string, PinnedCopy>;
}

/**
 * The exact copy of each record a request declared, by {@link heldRecordKey}.
 * It ends when its answer arrives or its read is forgotten, and the budget
 * never drops a copy. What is held past the budget is at most the declarations
 * of the ledger's eight reads and of eight retired ones, 2,048 copies each.
 */
export interface RangeDeclaration extends PinnedRecords {
  readonly line: number;
  readonly copies: ReadonlyMap<string, HeldCopy>;
}

export function heldRecordKey(kind: RecordKind, id: string): string {
  return `${kind}:${id}`;
}

/** Every record a complete answer carries, tagged or not. */
export function pinnedRecordsOf(range: OpenChatRangeResponse): PinnedRecords {
  const messages = range.messages.map(
    (record) => ({ kind: "message", id: record.messageId, record }) as const,
  );
  const events = range.events.map(
    (record) => ({ kind: "event", id: record.eventId, record }) as const,
  );
  return {
    copies: new Map(
      [...messages, ...events].map((copy) => [
        heldRecordKey(copy.kind, copy.id),
        { ...copy, bytes: recordByteLength(copy.record) },
      ]),
    ),
  };
}

/** The window's entry for a record: its body and what the window charges. */
function inWindow(window: RecordLedger, kind: RecordKind, id: string) {
  return kind === "message" ? window.messages.get(id) : window.events.get(id);
}

// The window can keep a content-equal copy across a seat.
function sameBody<T extends Body>(
  held: Body | undefined,
  served: T,
): held is T {
  return held !== undefined && jsonValuesEqual(held, served);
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

function retainedSize(bytes: number, bodies: number): RetainedValueSize {
  return {
    rawBytes: bytes,
    estimatedHeapBytes:
      bytes + bodies * CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES,
  };
}

/**
 * Records `chat.subscribe@1.60` answers served whole at a tag, so a later ask
 * can declare them. It charges each body it or a pin holds that the window
 * does not, once.
 */
export function createRangeRecordCache(
  maxBytes: number,
  pinned: () => readonly PinnedRecords[],
) {
  const entries = new Map<string, HeldCopy>();
  let line: number | null = null;
  let charged: {
    readonly bytes: number;
    readonly bodies: number;
    readonly pins: readonly PinnedRecords[];
  } | null = null;

  /**
   * Charge what is held, and drop the oldest entries past the budget.
   * Pinned copies are counted and never dropped.
   */
  function settle(window: RecordLedger): RetainedValueSize {
    const pins = pinned();
    const retained = new Set<Body>();
    let bytes = 0;
    function retain(copy: PinnedCopy, droppable: boolean): boolean {
      const { kind, id, record } = copy;
      if (retained.has(record) || inWindow(window, kind, id)?.record === record)
        return true;
      if (droppable && bytes + copy.bytes > maxBytes) return false;
      retained.add(record);
      bytes += copy.bytes;
      return true;
    }
    for (const { copies } of pins)
      for (const copy of copies.values()) retain(copy, false);
    for (const entry of [...entries.values()].reverse())
      if (!retain(entry, true))
        entries.delete(heldRecordKey(entry.kind, entry.id));
    charged = { bytes, bodies: retained.size, pins };
    return retainedSize(bytes, retained.size);
  }

  /**
   * The charge once the window replaced only the records of `messageIds`
   * since the last settle; settles when a counted pin has ended.
   */
  function recharge(
    messageIds: ReadonlySet<string>,
    before: RecordLedger,
    after: RecordLedger,
  ): RetainedValueSize {
    const pins = pinned();
    if (charged === null || charged.pins.some((pin) => !pins.includes(pin)))
      return settle(after);
    let { bytes, bodies } = charged;
    for (const id of messageIds) {
      const was = before.messages.get(id)?.record;
      const now = after.messages.get(id)?.record;
      if (was === now) continue;
      const key = heldRecordKey("message", id);
      const copies = [
        entries.get(key),
        ...pins.map((pin) => pin.copies.get(key)),
      ];
      // The body the window let go is charged now; the one it took is free.
      const unshared = copies.find(
        (copy) => copy !== undefined && copy.record === was,
      );
      const shared = copies.find(
        (copy) => copy !== undefined && copy.record === now,
      );
      bytes += (unshared?.bytes ?? 0) - (shared?.bytes ?? 0);
      bodies += Number(unshared !== undefined) - Number(shared !== undefined);
    }
    if (bytes > maxBytes && bytes > charged.bytes) return settle(after);
    charged = { bytes, bodies, pins: charged.pins };
    return retainedSize(bytes, bodies);
  }

  /** Keep each tagged record of the complete answer `range` as the newest. */
  function remember(
    range: OpenChatRangeResponse,
    current: number | null,
    window: RecordLedger,
  ): RetainedValueSize {
    if (current !== line) {
      entries.clear();
      line = current;
    }
    const tags = range.recordTags;
    if (current === null || tags === undefined) return settle(window);
    function put(served: ServedCopy): void {
      const { kind, id, tag, record } = served;
      if (!id.length || id.length > TRANSCRIPT_HELD_RECORD_ID_MAX_CHARS) return;
      const key = heldRecordKey(kind, id);
      const previous = entries.get(key);
      const held = inWindow(window, kind, id);
      const shared = held?.record === record;
      // A discarded answer cannot displace a body the window holds.
      if (!shared && previous !== undefined && previous.record === held?.record)
        return;
      entries.delete(key);
      if (!shared && previous?.tag === tag) {
        entries.set(key, previous);
        return;
      }
      entries.set(key, {
        ...served,
        bytes:
          held !== undefined && shared ? held.bytes : recordByteLength(record),
      });
    }
    const steered = steeredTurns(range.messages);
    for (const message of range.messages) {
      const id = message.messageId;
      if (!Object.hasOwn(tags.messages, id)) continue;
      const held = window.messages.get(id)?.record;
      put({
        kind: "message",
        id,
        tag: tags.messages[id],
        record: sameBody(held, message) ? held : message,
        turn:
          message.role === "assistant"
            ? assistantTurnKey(message)
            : (steered.get(id) ?? null),
      });
    }
    for (const event of range.events) {
      const id = event.eventId;
      if (!Object.hasOwn(tags.events, id)) continue;
      const held = window.events.get(id)?.record;
      put({
        kind: "event",
        id,
        tag: tags.events[id],
        record: sameBody(held, event) ? held : event,
        turn: typeof event.turnId === "string" ? event.turnId : null,
      });
    }
    return settle(window);
  }

  /**
   * The records held for `turns` (any, while the index names none), the
   * largest first past the bound; `null` when there are none.
   */
  function declare(
    current: number | null,
    turns: ReadonlySet<string> | null,
  ): RangeDeclaration | null {
    if (current === null || current !== line) return null;
    const reached: HeldCopy[] = [];
    for (const entry of entries.values())
      if (turns === null || (entry.turn !== null && turns.has(entry.turn)))
        reached.push(entry);
    if (reached.length === 0) return null;
    const bound =
      turns === null
        ? RANGE_RECORD_FALLBACK_MAX
        : TRANSCRIPT_RANGE_HELD_RECORDS_MAX;
    const chosen =
      reached.length <= bound
        ? reached
        : // A declared record saves its body, so the largest go first.
          reached.sort((a, b) => b.bytes - a.bytes).slice(0, bound);
    return {
      line: current,
      copies: new Map(
        chosen.map((copy) => [heldRecordKey(copy.kind, copy.id), copy]),
      ),
    };
  }

  return {
    declare,
    remember,
    settle,
    recharge,
    clear: (): void => {
      entries.clear();
      line = null;
      charged = null;
    },
  };
}
