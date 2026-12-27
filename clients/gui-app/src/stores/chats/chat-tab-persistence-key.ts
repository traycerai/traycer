/**
 * Dual-key identity for the per-tab chat UI restoration family.
 * The tab key (`tileInstanceId`) is primary - unchanged,
 * unique per open, evicted outright when the tab permanently
 * closes. The chat key is durable (`${epicId}:${chatId}`, the
 * `chatSessionKey` precedent in `session-registry.ts:283`): it survives a
 * close/reopen and is shared last-writer-wins across every view of the same
 * chat, so reopening a closed chat can restore even though its old
 * `tileInstanceId` is gone for good.
 *
 * Every registry in the family (scroll cache, A2A/activity-group/tool/
 * subagent open state, tile-find session, minimap active entry) derives its
 * two keys through this one module so the format never drifts between them.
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
