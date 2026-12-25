import { sameProjectedSegment } from "@/components/courier/courier-transcript-projection";
import type { ChatMessage, MessageSegment } from "@/stores/composer/chat-store";
import type { TranscriptState } from "./types";

export interface LiveValues {
  readonly state: TranscriptState;
  readonly names: ReadonlyMap<string, string>;
  /** The rendered messages the list was last given. */
  readonly messages: ReadonlyArray<ChatMessage>;
}

/** The open chat's changing parts, for screens drawn outside its tree. */
export class LiveTranscript {
  private readonly listeners = new Set<() => void>();

  constructor(private values: LiveValues) {}

  readonly get = () => this.values;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  set(next: Partial<LiveValues>) {
    const values = { ...this.values, ...next };
    if (
      values.state === this.values.state &&
      values.names === this.values.names &&
      values.messages === this.values.messages
    )
      return;
    this.values = values;
    for (const listener of this.listeners) listener();
  }
}

/** The newest copy of a message. An item can hold one drawn earlier. */
export function messageNow(
  live: LiveTranscript,
  message: ChatMessage,
): ChatMessage {
  return live.get().messages.findLast(({ id }) => id === message.id) ?? message;
}

/** Reads one segment, the same object until something in it changes. */
export function segmentReader(
  live: LiveTranscript,
  id: string,
): () => MessageSegment | null {
  let messages: LiveValues["messages"] | null = null;
  let held: MessageSegment | null = null;
  return () => {
    const next = live.get().messages;
    if (next === messages) return held;
    messages = next;
    const found = findSegment(next, id);
    if (
      found === null ||
      held === null ||
      found.kind !== held.kind ||
      !sameProjectedSegment(held, found)
    )
      held = found;
    return held;
  };
}

/** The newest rows first: what is watched is nearly always still running. */
function findSegment(
  messages: ReadonlyArray<ChatMessage>,
  id: string,
): MessageSegment | null {
  for (let index = messages.length - 1; index >= 0; index--) {
    const found = within(messages[index].segments, id);
    if (found !== null) return found;
  }
  return null;
}

function within(
  segments: ReadonlyArray<MessageSegment>,
  id: string,
): MessageSegment | null {
  for (const segment of segments) {
    if (segment.id === id) return segment;
    const nested =
      segment.kind === "subagent" ? within(segment.children, id) : null;
    if (nested !== null) return nested;
  }
  return null;
}
