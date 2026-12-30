import { CHAT_SUBSCRIBE_RECORDS_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import {
  exactTags,
  type TurnBodies,
  type TurnFrame,
  type ReadTurnFrame,
  type RecordKey,
  type RecordRef,
} from "@traycer/protocol/host/agent/gui/subscribe-records";
import type { TaggedLedgerEntry } from "./turn-records";
import type {
  OpenChatRangeResponse,
  TranscriptOmittedRecord,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type {
  OpenChatEvent,
  OpenMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  heldRecordKey,
  type RangeDeclaration,
} from "@/stores/chats/range-record-cache";

type Ids = Readonly<Record<"message" | "event", ReadonlySet<string>>>;

interface Restored<T> {
  readonly index: number;
  readonly record: T;
}

/** `served` with `restored` put back; `null` for an index out of order or past the end. */
function completeArray<T>(
  served: readonly T[],
  restored: readonly Restored<T>[],
): T[] | null {
  const complete: T[] = [];
  let taken = 0;
  for (const { index, record } of restored) {
    const gap = index - complete.length;
    if (gap < 0 || taken + gap > served.length) return null;
    complete.push(...served.slice(taken, taken + gap), record);
    taken += gap;
  }
  return [...complete, ...served.slice(taken)];
}

function restoreOmitted(
  range: OpenChatRangeResponse,
  omitted: readonly TranscriptOmittedRecord[],
  declaration: RangeDeclaration,
  served: Ids,
): OpenChatRangeResponse | null {
  const tags: Record<"message" | "event", Record<string, string>> = {
    message: { ...range.recordTags?.messages },
    event: { ...range.recordTags?.events },
  };
  const messages: Restored<OpenMessage>[] = [];
  const events: Restored<OpenChatEvent>[] = [];
  for (const { kind, id, tag, index } of omitted) {
    const copy = declaration.copies.get(heldRecordKey(kind, id));
    if (
      copy?.tag !== tag ||
      served[kind].has(id) ||
      Object.hasOwn(tags[kind], id)
    )
      return null;
    tags[kind][id] = tag;
    if (copy.kind === "message") messages.push({ index, record: copy.record });
    else events.push({ index, record: copy.record });
  }
  const complete = {
    messages: completeArray(range.messages, messages),
    events: completeArray(range.events, events),
  };
  if (complete.messages === null || complete.events === null) return null;
  const { omitted: _omitted, ...rest } = range;
  return {
    ...rest,
    messages: complete.messages,
    events: complete.events,
    recordTags: { messages: tags.message, events: tags.event },
  };
}

/**
 * The complete answer `range` stands for, each record the host left out put
 * back from the copy its request declared, or `null` when no conforming host
 * sends it. Nothing reads an answer before this, and `null` is an answer never
 * received. `declaration` is `null` when the request declared nothing or the
 * ledger no longer tracks it; `line` is `null` below `1.60`. No conforming host
 * sends `omitted` or `recordTags` below `1.60`, an id twice in one kind, or an
 * omission its request did not declare on this line at that tag, also served
 * or tagged whole, repeated, out of order, or past the complete array.
 */
export function validateRangeAnswer(
  range: OpenChatRangeResponse,
  declaration: RangeDeclaration | null,
  line: number | null,
): OpenChatRangeResponse | null {
  const served = {
    message: new Set(range.messages.map(({ messageId }) => messageId)),
    event: new Set(range.events.map(({ eventId }) => eventId)),
  };
  if (
    (line === null &&
      (range.omitted !== undefined || range.recordTags !== undefined)) ||
    served.message.size !== range.messages.length ||
    served.event.size !== range.events.length
  )
    return null;
  const omitted = range.omitted ?? [];
  if (omitted.length === 0) return range;
  return declaration !== null && declaration.line === line
    ? restoreOmitted(range, omitted, declaration, served)
    : null;
}

function pins(
  refs: readonly RecordRef[],
  declaration: RangeDeclaration | null,
): TaggedLedgerEntry[] | null {
  const entries: TaggedLedgerEntry[] = [];
  for (const { kind, id, tag } of refs) {
    const entry = declaration?.copies.get(heldRecordKey(kind, id))?.entry;
    if (entry?.tag !== tag) return null;
    entries.push(entry);
  }
  return entries;
}

/** The request ledger checks request ID, stream and coordinates. Ranges
 * contribute only offers, never placement or membership, even on a full hit. */
export function validateTurnRange(
  range: OpenChatRangeResponse,
  declaration: RangeDeclaration | null,
): {
  bodies: TurnBodies;
  entries: readonly TaggedLedgerEntry[];
  complete: OpenChatRangeResponse;
} | null {
  const { messages, events, recordTags } = range;
  if (!recordTags || range.heldTurn) return null;
  const bodies = { messages, events, recordTags };
  if (!exactTags(bodies)) return null;
  const complete = validateRangeAnswer(
    range,
    declaration,
    CHAT_SUBSCRIBE_RECORDS_MINOR,
  );
  if (!complete) return null;
  const entries = pins(range.omitted ?? [], declaration);
  return entries && { bodies, entries, complete };
}

function key({ kind, id }: RecordKey): string {
  return heldRecordKey(kind, id);
}

function requestedTags(
  request: ReadTurnFrame["request"],
  order: RecordRef[],
): Map<string, string> {
  const wanted = request.want === "all" ? null : new Set(request.want.map(key));
  const pending = new Map<string, string>();
  for (const ref of order)
    if (!wanted || wanted.has(key(ref))) pending.set(key(ref), ref.tag);
  return pending;
}

/** The wire checks ownership and mutually exclusive claims. Only the client
 * knows the original want list and the exact objects offered by this read. */
export function validateTurnAnswer(
  frame: TurnFrame,
  request: ReadTurnFrame["request"],
  declaration: RangeDeclaration | null,
): readonly TaggedLedgerEntry[] | null {
  const { answer, bodies } = frame;
  if (
    !answer ||
    answer.requestId !== request.requestId ||
    answer.turnId !== request.turnId
  )
    return null;
  if (answer.status === "retry") return [];
  const target = frame.turns.find((t) => t.turnId === request.turnId);
  if (!target) return null;
  const pending = requestedTags(request, target.order);
  for (const ref of answer.unchanged) {
    if (pending.get(key(ref)) !== ref.tag) return null;
    pending.delete(key(ref));
  }
  for (const unavailable of answer.unavailable)
    if (!pending.delete(key(unavailable))) return null;
  // A cold offer may be behind the manifest. The slot stays missing and
  // the planner asks for a serialized current base.
  for (const message of bodies.messages)
    pending.delete(heldRecordKey("message", message.messageId));
  for (const event of bodies.events)
    pending.delete(heldRecordKey("event", event.eventId));
  return pending.size ? null : pins(answer.unchanged, declaration);
}
