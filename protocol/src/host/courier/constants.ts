import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";

/**
 * The recipient an agent names in `traycer_send_message` to speak to the
 * person reading its task. It never names an agent.
 */
export const COURIER_PERSON_RECIPIENT = "person";

const BOT_GREETING_MESSAGE_ID_PREFIX = "bot-greeting:";

/**
 * The reserved message id of a new bot's greeting instruction: one per chat.
 * The row is Traycer's, not the person's; the app reads it to draw a chat that
 * opened with a greeting turn.
 */
export function botGreetingMessageId(chatId: string): string {
  return `${BOT_GREETING_MESSAGE_ID_PREFIX}${chatId}`;
}

export function isBotGreetingMessageId(messageId: string): boolean {
  return messageId.startsWith(BOT_GREETING_MESSAGE_ID_PREFIX);
}

/**
 * Whether a message is a new bot's greeting instruction: the reserved id AND
 * Traycer's own sender. A row under the reserved id from any other sender is
 * not a greeting and is read as an ordinary message.
 */
export function isBotGreetingMessage(message: {
  readonly messageId: string;
  readonly senderAgentId: string | null;
}): boolean {
  return (
    isBotGreetingMessageId(message.messageId) &&
    message.senderAgentId === TRAYCER_SYSTEM_SENDER_AGENT_ID
  );
}
