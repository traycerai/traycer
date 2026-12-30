import { segmentKey } from "@/stores/chats/segment-block-ids";
import { createContext } from "react";
import {
  pastEventsOf,
  tryEventPrompt,
} from "@/components/chat/segments/past-events";
import { parseLeadingSlashCommand } from "@/lib/composer/tiptap-json-content";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";

/**
 * The next steps the person has sent from each bot reply in a chat, by the
 * reply's block id. Read from the transcript, not kept by the buttons, so a
 * used step stays used across a reload, in both views and on every device,
 * and a click on it again is never a second send of the same message.
 */
export type UsedReplyNextSteps = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * A message of the person's that left their hands and is not a transcript row:
 * queued behind the bot's turn, or held until a sleeping sandbox is up.
 */
export interface UnsentPersonMessage {
  readonly text: string;
  readonly sentAt: number;
}

export const UnsentPersonMessagesContext = createContext<
  ReadonlyArray<UnsentPersonMessage>
>([]);

const NONE_USED: UsedReplyNextSteps = new Map();

export const UsedReplyNextStepsContext =
  createContext<UsedReplyNextSteps>(NONE_USED);

/**
 * A step under a reply is used once a message the person sent after that
 * reply has exactly the step's text ({@link asCompared}), whether it is in the
 * transcript or still `unsent`. The same words offered again under a
 * later reply are a fresh step there until they are sent again. "After" is
 * by when each was sent, not by row order: a message the person sent while
 * the turn still ran is drawn at the turn's start.
 */
export function usedReplyNextSteps(
  messages: ReadonlyArray<ChatMessage>,
  unsent: ReadonlyArray<UnsentPersonMessage>,
): UsedReplyNextSteps {
  // When the person last sent each text, so every step is one lookup.
  const lastSentAt = new Map<string, number>();
  const note = (content: string, at: number) => {
    const text = asCompared(content);
    const previous = lastSentAt.get(text);
    if (text.length > 0 && (previous === undefined || at > previous)) {
      lastSentAt.set(text, at);
    }
  };
  for (const message of messages) {
    if (message.role !== "user" || message.agentSenderInfo !== null) continue;
    note(message.content, message.sentAt ?? message.createdAt);
  }
  for (const message of unsent) note(message.text, message.sentAt);
  if (lastSentAt.size === 0) return NONE_USED;
  const used = new Map<string, ReadonlySet<string>>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const segment of message.segments) {
      if (segment.kind !== "tool") continue;
      const replyAt = segment.startedAt;
      const sent = offeredSteps(segment).filter((step) => {
        const sentAt = lastSentAt.get(asCompared(step));
        return sentAt !== undefined && sentAt > replyAt;
      });
      if (sent.length > 0) used.set(segmentKey(segment), new Set(sent));
    }
  }
  return used;
}

/**
 * `text` in the form a step and what it sent are compared in. A skill named at
 * the start, `$review` or `/Review`, is sent as `/review`, the way the computer
 * spells it.
 */
function asCompared(text: string): string {
  const trimmed = text.trim();
  const command = parseLeadingSlashCommand(trimmed);
  return command === null
    ? trimmed
    : `/${command.name.toLowerCase()}${trimmed.slice(command.end)}`;
}

/** What a call offers to send: a reply's steps, or past events to try. */
function offeredSteps(segment: ToolSegment): ReadonlyArray<string> {
  const past = pastEventsOf(segment);
  return past?.kind === "recent"
    ? past.events.map((event) =>
        tryEventPrompt({ ...event, provider: past.provider }),
      )
    : (segment.nextSteps ?? []);
}

export function sameUsedReplyNextSteps(
  held: UsedReplyNextSteps,
  next: UsedReplyNextSteps,
): boolean {
  if (held.size !== next.size) return false;
  for (const [blockId, steps] of next) {
    const heldSteps = held.get(blockId);
    if (heldSteps === undefined || heldSteps.size !== steps.size) return false;
    for (const step of steps) if (!heldSteps.has(step)) return false;
  }
  return true;
}
