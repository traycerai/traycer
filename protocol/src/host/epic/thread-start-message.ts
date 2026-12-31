import { extractPlainTextFromComposerJSONContent } from "@traycer/protocol/common/composer-plain-text";
import type { OpenMessage } from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  THREAD_START_MESSAGE_MAX_CHARS,
  type ThreadStartMessage,
} from "@traycer/protocol/host/epic/thread-starts";

/**
 * The message a thread started from, found among its bot's `messages` by the
 * id the thread recorded: a person's message, or one of the bot's bubbles by
 * its block id. `null` when none of them holds it, or it has no text of its
 * own, as a question card.
 */
export function threadStartMessageIn(
  messages: ReadonlyArray<OpenMessage>,
  anchorMessageId: string,
): ThreadStartMessage | null {
  for (const message of messages) {
    if (message.role === "user") {
      if (message.messageId !== anchorMessageId) continue;
      return startMessage(
        "person",
        extractPlainTextFromComposerJSONContent(message.message.content),
      );
    }
    const block = message.blocks.find(
      (candidate) => candidate.blockId === anchorMessageId,
    );
    if (block === undefined) continue;
    if (block.type === "text") return startMessage("bot", block.text);
    if (block.type === "tool_call" && block.agentMessageSend !== null) {
      return startMessage("bot", block.agentMessageSend.message);
    }
    return null;
  }
  return null;
}

function startMessage(
  from: ThreadStartMessage["from"],
  text: string,
): ThreadStartMessage | null {
  if (text.trim().length === 0) return null;
  if (text.length <= THREAD_START_MESSAGE_MAX_CHARS) return { from, text };
  const cut = text.slice(0, THREAD_START_MESSAGE_MAX_CHARS - 1);
  // Not between the two halves of one character.
  return { from, text: `${cut.replace(/[\uD800-\uDBFF]$/, "")}…` };
}
