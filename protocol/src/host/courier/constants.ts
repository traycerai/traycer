import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/roles";

/**
 * The recipient an agent names in `traycer_send_message` to speak to the
 * person reading its task. It never names an agent.
 */
export const COURIER_PERSON_RECIPIENT = "person";

const BOT_GREETING_MESSAGE_ID_PREFIX = "bot-greeting:";

/**
 * The message id under which a host writes a new bot's greeting instruction
 * (`epic.createChat@1.7` `greeting`): one per chat. The row is Traycer's, not
 * the person's; the app reads it to tell a live greeting from none.
 */
export function botGreetingMessageId(chatId: string): string {
  return `${BOT_GREETING_MESSAGE_ID_PREFIX}${chatId}`;
}

export function isBotGreetingMessageId(messageId: string): boolean {
  return messageId.startsWith(BOT_GREETING_MESSAGE_ID_PREFIX);
}

/**
 * Whether a message is a new bot's greeting instruction: the reserved id AND
 * Traycer's own sender. A host refuses the reserved id on any message a
 * caller supplies, so a row under it from any other sender is not a greeting
 * and is read as an ordinary message.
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
