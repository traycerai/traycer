import type {
  OpenMessage,
  OpenUserMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { personReactionOfContent } from "@traycer/protocol/host/courier/person-reaction";
import { otherPersonSenderId } from "@/lib/chat/sender-display";
import type { AuthProfile } from "@/stores/auth/auth-store";
import type { CourierQuotedMessage } from "@/stores/courier/courier-reply-store";
import {
  holdsEveryRecordFrom,
  skeletonOrdinalByRowId,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

/**
 * The viewer's own messages they may edit, by message id: those after the
 * last loaded message another person wrote.
 *
 * An edit clears the message and everything after it, so a message with
 * another person's message below it is not the viewer's to rewrite, and
 * neither is a message another person wrote. Agents' messages are not a
 * person's and do not count, and neither does a person's reaction to a bot's
 * send. A Slack post is its author's, whatever sender its row carries, and is
 * never editable here.
 *
 * Only loaded rows are read. Nobody but the viewer can write into a chat the
 * viewer can change, so another person's row is one carried in (a clone, a
 * chat from before that rule, a Slack post). One of those below a message,
 * in rows not loaded here, is not seen.
 */
export function ownEditableMessageIds(input: {
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly profile: AuthProfile | null;
}): ReadonlySet<string> {
  const { messages, profile } = input;
  const editable = new Set<string>();
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== "user" || message.sender.type !== "user") continue;
    // A reaction, or its clearing, is no one's writing: it neither blocks the
    // messages above it nor is a message to edit.
    if (
      message.message.kind === "user" &&
      personReactionOfContent(message.message.content) !== null
    ) {
      continue;
    }
    if (writtenByAnotherPerson(message, profile)) break;
    if (message.message.kind !== "user") continue;
    editable.add(message.messageId);
  }
  return editable;
}

/**
 * Whether another person wrote this row, by the rule the host applies to an
 * edit or a delete. A Slack post's row carries the bot's own sender, so its
 * author is the Slack user's Traycer account, and one with none is someone
 * else's. A row whose sender id is empty (rebuilt without a readable sender)
 * names nobody, as "system" does.
 */
function writtenByAnotherPerson(
  message: OpenUserMessage,
  profile: AuthProfile | null,
): boolean {
  if (message.message.kind === "slack") {
    const authorId = message.message.author.traycerUserId;
    return authorId === null || authorId !== profile?.userId;
  }
  if (message.sender.type === "user" && message.sender.userId === "") {
    return false;
  }
  return otherPersonSenderId(message.sender, profile) !== null;
}

/**
 * Whether sending an edit of `messageId` clears any message after it: so
 * when one follows it, or when the window does not hold every row below it.
 */
export function editClearsLaterMessages(input: {
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly transcriptWindow: TranscriptWindow | null;
  readonly messageId: string;
}): boolean {
  const { messageId, messages, transcriptWindow } = input;
  if (
    transcriptWindow !== null &&
    !holdsEveryRecordFrom(transcriptWindow, messageId)
  ) {
    return true;
  }
  const index = messages.findIndex(
    (message) => message.role === "user" && message.messageId === messageId,
  );
  return index === -1 || index < messages.length - 1;
}

/**
 * Whether an edit of `editedMessageId` clears the message a pending reply
 * quotes: a person's message by its id or a bot's bubble by its block id, at
 * or after the edited one. One not loaded here may be below it whenever the
 * window does not hold every row from the edited message.
 */
export function editClearsQuotedMessage(input: {
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly transcriptWindow: TranscriptWindow | null;
  readonly editedMessageId: string;
  readonly quoted: CourierQuotedMessage;
}): boolean {
  const { messages, quoted, transcriptWindow } = input;
  // A held send can still be stored at its old ordinal after a shrink.
  // The replacement index knows the order even while bodies are pending.
  if (quoted.kind === "message" && transcriptWindow !== null) {
    const positions = skeletonOrdinalByRowId(transcriptWindow.skeleton);
    const from = positions.get(input.editedMessageId);
    const target = positions.get(quoted.messageId);
    if (from !== undefined && target !== undefined) return target >= from;
  }
  const edited = messages.findIndex(
    (message) =>
      message.role === "user" && message.messageId === input.editedMessageId,
  );
  const quotedAt = messages.findIndex((message) =>
    quoted.kind === "message"
      ? message.messageId === quoted.messageId
      : message.role === "assistant" &&
        message.blocks.some((block) => block.blockId === quoted.blockId),
  );
  if (edited !== -1 && quotedAt !== -1) return quotedAt >= edited;
  return (
    input.transcriptWindow !== null &&
    !holdsEveryRecordFrom(input.transcriptWindow, input.editedMessageId)
  );
}
