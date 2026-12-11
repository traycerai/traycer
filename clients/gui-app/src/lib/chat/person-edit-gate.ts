import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { otherPersonSenderId } from "@/lib/chat/sender-display";
import type { AuthProfile } from "@/stores/auth/auth-store";
import {
  holdsEveryRecordFrom,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

/**
 * The viewer's own messages they may edit, by message id: those after the
 * last message another person wrote, from which every row below is held.
 *
 * An edit clears the message and everything after it, so a message with
 * another person's message anywhere below it is not the viewer's to rewrite,
 * and neither is a message another person wrote. A row below that is not held
 * could be one, so a message the window cannot see the bottom of offers no
 * edit. Agents' messages are not a person's and do not count.
 *
 * `transcriptWindow` is `null` where `messages` is the whole transcript.
 */
export function ownEditableMessageIds(input: {
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly transcriptWindow: TranscriptWindow | null;
  readonly profile: AuthProfile | null;
}): ReadonlySet<string> {
  const { messages, profile, transcriptWindow } = input;
  // Newest first, stopping at another person's message.
  const newestFirst: string[] = [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== "user" || message.sender.type !== "user") continue;
    if (otherPersonSenderId(message.sender, profile) !== null) break;
    newestFirst.push(message.messageId);
  }
  if (transcriptWindow === null) return new Set(newestFirst);
  // Holding every row from a message holds every row from each later one, so
  // the held ones are a newest-first prefix: find where it ends.
  let held = 0;
  let unheld = newestFirst.length;
  while (held < unheld) {
    const middle = Math.floor((held + unheld) / 2);
    if (holdsEveryRecordFrom(transcriptWindow, newestFirst[middle])) {
      held = middle + 1;
    } else {
      unheld = middle;
    }
  }
  return new Set(newestFirst.slice(0, held));
}

/**
 * How many messages after `messageId` an edit of it clears, or `null` when the
 * window does not hold every row below it.
 */
export function messagesClearedByEdit(input: {
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly transcriptWindow: TranscriptWindow | null;
  readonly messageId: string;
}): number | null {
  const { messageId, messages, transcriptWindow } = input;
  if (
    transcriptWindow !== null &&
    !holdsEveryRecordFrom(transcriptWindow, messageId)
  ) {
    return null;
  }
  const index = messages.findIndex(
    (message) => message.role === "user" && message.messageId === messageId,
  );
  return index === -1 ? null : messages.length - index - 1;
}
