import { assistantRow } from "@traycer/protocol/host/agent/gui/__tests__/chat-subscribe-frame-fixtures";
import {
  openAssistantMessageSchema,
  type OpenChatEvent,
  type OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type { OpenChatRangeResponse } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { CHAT_SUBSCRIBE_HELD_RECORDS_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-held-records";
import { recordByteLength } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import {
  heldRecordKey,
  type HeldCopy,
  type RangeDeclaration,
} from "@/stores/chats/range-record-cache";
import type { RecordLedger } from "@/stores/chats/transcript-window";

export const LINE = CHAT_SUBSCRIBE_HELD_RECORDS_MINOR;

const assistant = openAssistantMessageSchema.parse(assistantRow([]));

export function turnMessage(turnId: string, text: string): OpenMessage {
  return {
    ...assistant,
    messageId: turnId,
    turnId,
    blocks: [
      {
        type: "text",
        blockId: `${turnId}-text`,
        status: "completed",
        timestamp: 2,
        text,
        providerNotice: null,
      },
    ],
  };
}

export function turnEvent(eventId: string, turnId: string): OpenChatEvent {
  return {
    eventId,
    type: "queue.cancelled",
    timestamp: 3,
    clientActionId: null,
    actor: null,
    message: null,
    turnId,
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    severity: "info",
    metadata: {},
  };
}

/** A 1.59 answer serving `messages` and `events` whole, each at `tag`. */
export function servedWhole(input: {
  readonly requestId: string;
  readonly messages: readonly OpenMessage[];
  readonly events: readonly OpenChatEvent[];
  readonly tag: string;
}): OpenChatRangeResponse {
  return {
    requestId: input.requestId,
    epoch: 1,
    fromOrdinal: 0,
    rowIds: input.messages.map(({ messageId }) => `row-${messageId}`),
    messages: [...input.messages],
    events: [...input.events],
    rowContext: {},
    reachedStart: false,
    reachedEnd: false,
    recordTags: {
      messages: Object.fromEntries(
        input.messages.map(({ messageId }) => [messageId, input.tag]),
      ),
      events: Object.fromEntries(
        input.events.map(({ eventId }) => [eventId, input.tag]),
      ),
    },
  };
}

/** The copy a request declares of `record` at `tag`. */
export function heldCopy(
  record: OpenMessage | OpenChatEvent,
  tag: string,
): HeldCopy {
  const facts = { tag, turn: null, bytes: recordByteLength(record) };
  return "eventId" in record
    ? { ...facts, kind: "event", id: record.eventId, record }
    : { ...facts, kind: "message", id: record.messageId, record };
}

/** A declaration on `line` of `copies`. */
export function declarationOf(
  copies: readonly HeldCopy[],
  line: number,
): RangeDeclaration {
  return {
    line,
    copies: new Map(
      copies.map((copy) => [heldRecordKey(copy.kind, copy.id), copy]),
    ),
  };
}

/** The records of a window holding exactly `records`, each at its size. */
export function windowHolding(
  records: readonly (OpenMessage | OpenChatEvent)[],
): RecordLedger {
  const entry = <T extends OpenMessage | OpenChatEvent>(record: T) => ({
    record,
    bytes: recordByteLength(record),
    servedAt: 0,
    touchedAt: 0,
  });
  return {
    messages: new Map(
      records.flatMap((record) =>
        "eventId" in record ? [] : [[record.messageId, entry(record)] as const],
      ),
    ),
    events: new Map(
      records.flatMap((record) =>
        "eventId" in record ? [[record.eventId, entry(record)] as const] : [],
      ),
    ),
    revision: 0,
  };
}

export const NOTHING_HELD: RecordLedger = windowHolding([]);

/** A map that counts every `get`. */
export class CountingMap<K, V> extends Map<K, V> {
  constructor(
    entries: ReadonlyMap<K, V>,
    private readonly onGet: () => void,
  ) {
    super(entries);
  }

  override get(key: K): V | undefined {
    this.onGet();
    return super.get(key);
  }
}

/** `window` read through maps that count every lookup. */
export function countingLedger(
  window: RecordLedger,
  onGet: () => void,
): RecordLedger {
  return {
    messages: new CountingMap(window.messages, onGet),
    events: new CountingMap(window.events, onGet),
    revision: window.revision,
  };
}
