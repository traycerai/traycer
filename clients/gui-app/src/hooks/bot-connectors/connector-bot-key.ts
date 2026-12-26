import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";

/**
 * A bot's full key as traycer-server names it: the task, the chat record's
 * owner as the host published it, and the chat. Null while the record has not
 * named its owner; nothing is sent for a bot without one.
 */
export function connectorBotKeyOf(
  taskId: string,
  chat: { readonly id: string; readonly userId: string | null },
): ConnectorBotKey | null {
  return chat.userId === null
    ? null
    : { taskId, botOwnerKey: chat.userId, botChatId: chat.id };
}

export function sameConnectorBot(
  left: ConnectorBotKey,
  right: ConnectorBotKey,
): boolean {
  return (
    left.taskId === right.taskId &&
    left.botOwnerKey === right.botOwnerKey &&
    left.botChatId === right.botChatId
  );
}
