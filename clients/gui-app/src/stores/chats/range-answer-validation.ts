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
 * ledger no longer tracks it; `line` is `null` below `1.59`. No conforming host
 * sends `omitted` or `recordTags` below `1.59`, an id twice in one kind, or an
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
