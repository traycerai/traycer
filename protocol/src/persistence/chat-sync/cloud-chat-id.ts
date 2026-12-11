import { v5 as uuidv5 } from "uuid";

/** The longest chat id the cloud holds: its `chats.id` is 36 characters wide. */
export const MAX_CLOUD_CHAT_ID_CHARS = 36;

/**
 * The namespace {@link cloudChatIdOf} derives under. Fixed for good: every
 * derived id a row, a mention or a local store holds depends on it.
 */
const CLOUD_CHAT_ID_NAMESPACE = "9c81e4d5-2569-4d9c-bd3c-685ef23816f4";

/**
 * The id the cloud holds a chat under.
 *
 * An id the cloud can hold is its own cloud id. A longer one - the v1
 * task-chain migration names a phase's chat `<taskId>-phase-conversation`, 55
 * characters - is held under the UUIDv5 of the whole id, so everything that
 * meets the long id (the room-chat converter, the artifact importer, a host
 * listing a room's entry, a chat mention) arrives at the same row.
 */
export function cloudChatIdOf(chatId: string): string {
  return chatId.length <= MAX_CLOUD_CHAT_ID_CHARS
    ? chatId
    : uuidv5(chatId, CLOUD_CHAT_ID_NAMESPACE);
}
