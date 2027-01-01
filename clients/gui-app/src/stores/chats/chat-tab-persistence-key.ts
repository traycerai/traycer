/**
 * Use these keys for chat registries that share state by epicId:chatId.
 * The tab key is unique per open and evicted on permanent close. The
 * last durable write wins across tiles sharing a chat key. Reading
 * positions use a separate content key that includes the host.
 */
export interface ChatTabPersistenceIdentity {
  readonly tileInstanceId: string;
  readonly epicId: string;
  readonly chatId: string;
  /** Bound host when known; legacy/test callers may omit it. */
  readonly hostId?: string | null;
}

/** Marks what the view of a chat drawn as a conversation keeps for itself. */
const COURIER_KEY_PREFIX = "courier:";

/**
 * `chat` as one of its two views. A chat drawn as a conversation lists other
 * rows than its full transcript, so its saved positions live under their own
 * keys.
 */
export function chatViewPersistenceIdentity(
  chat: ChatTabPersistenceIdentity,
  courierSkin: boolean,
): ChatTabPersistenceIdentity {
  if (!courierSkin) return chat;
  return {
    ...chat,
    tileInstanceId: courierTabKey(chat.tileInstanceId),
    chatId: COURIER_KEY_PREFIX + chat.chatId,
  };
}

export function courierTabKey(tileInstanceId: string): string {
  return COURIER_KEY_PREFIX + tileInstanceId;
}

/** Both per-view keys become unreachable when their tile permanently closes. */
export function chatViewTabKeys(tileInstanceIds: readonly string[]): string[] {
  return tileInstanceIds.flatMap((id) => [id, courierTabKey(id)]);
}

export function chatTabPersistenceTabKey(
  identity: Pick<ChatTabPersistenceIdentity, "tileInstanceId">,
): string {
  return identity.tileInstanceId;
}

export function chatTabPersistenceChatKey(
  identity: Pick<ChatTabPersistenceIdentity, "epicId" | "chatId">,
): string {
  return `${identity.epicId}:${identity.chatId}`;
}
