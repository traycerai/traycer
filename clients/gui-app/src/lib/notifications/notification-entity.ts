import type {
  HostNotificationCloudEntryV210,
  HostNotificationsEntityRef,
  HostNotificationsPresenceEntity,
} from "@traycer/protocol/host/notifications/contracts";
import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";

/**
 * The listed chat id for a host/cloud notification entry's `chatId` column.
 * Rows written under a pre-cloud long chat id (such as a v1 task chain's
 * `<taskId>-phase-conversation`) map to their cloud id so every notification
 * consumer compares and keys on the same id the chat is listed under.
 */
export function listedNotificationEntryChatId(
  chatId: string | null,
): string | null {
  return chatId === null ? null : cloudChatIdOf(chatId);
}

/**
 * The entity a HOST notification addresses, from the wire entry's typed
 * entity fields (sourced host-side from the row's durable columns). This is
 * the one contract for host rows: a payload the semantic parse rejects still
 * addresses its entity, and a payload cannot claim an entity its row does
 * not have. The payload-based reader below serves app-local notifications
 * only, whose payloads are renderer-typed.
 *
 * Both name a chat as it is listed: a row written under an id from before
 * the cloud held the chat (a v1 task chain's `<taskId>-phase-conversation`)
 * addresses it by its cloud id.
 */
export function notificationEntityFromHostEntry(
  entry: HostNotificationCloudEntryV210,
): HostNotificationsEntityRef | null {
  if (entry.epicId === null) return null;
  const chatId = listedNotificationEntryChatId(entry.chatId);
  return chatId === null
    ? { epicId: entry.epicId }
    : { epicId: entry.epicId, chatId };
}

/** Returns the table entity addressed by an app-local notification payload. */
export function notificationEntityFromPayload(
  payload: unknown,
): HostNotificationsEntityRef | null {
  if (!isRecord(payload)) return null;
  const record = payload;
  const epicId = readNonEmptyString(record.epicId);
  if (epicId === null) return null;
  if (record.kind === "terminal") {
    const terminalId = readNonEmptyString(record.terminalId);
    return terminalId === null ? { epicId } : { epicId, chatId: terminalId };
  }
  const chatId = readNonEmptyString(record.chatId);
  return chatId === null
    ? { epicId }
    : { epicId, chatId: cloudChatIdOf(chatId) };
}

export function notificationEntitiesMatch(
  left: HostNotificationsEntityRef,
  right: HostNotificationsEntityRef,
): boolean {
  return left.epicId === right.epicId && left.chatId === right.chatId;
}

/**
 * Whether a notification's entity is covered by a focused presence entity,
 * mirroring the host emission service's suppression semantics: the epic must
 * match, and a chat-addressed notification additionally needs the same chat
 * in focus. An epic-level notification is covered by any focused tile inside
 * that epic; a chat-level one is not covered by a sibling chat.
 */
export function notificationEntityMatchesPresence(
  entity: HostNotificationsEntityRef,
  presence: HostNotificationsPresenceEntity,
): boolean {
  if (presence.epicId !== entity.epicId) return false;
  return entity.chatId === undefined || presence.chatId === entity.chatId;
}

export function notificationPayloadBelongsToEntity(
  payload: unknown,
  entity: HostNotificationsEntityRef,
): boolean {
  const payloadEntity = notificationEntityFromPayload(payload);
  if (payloadEntity === null || payloadEntity.epicId !== entity.epicId) {
    return false;
  }
  return entity.chatId === undefined
    ? payloadEntity.chatId === undefined
    : payloadEntity.chatId === entity.chatId;
}

/** Returns whether a payload belongs anywhere under an epic's rollup scope. */
export function notificationPayloadBelongsToEpic(
  payload: unknown,
  epicId: string,
): boolean {
  return notificationEntityFromPayload(payload)?.epicId === epicId;
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}
