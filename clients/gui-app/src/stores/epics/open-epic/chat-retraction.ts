import type { ChatRecordRemovalReason } from "@traycer/protocol/host/epic/chat-records";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatRetractions } from "@/stores/epics/open-epic/types";

/**
 * What the retractions of one chat id say of the copy named: the reason they
 * all agree on, or `null` where they differ or name another copy. An owner or
 * a host given as `null` leaves that part of the copy open.
 */
export function agreedChatRetraction(
  chatRetractions: ChatRetractions,
  chat: {
    readonly chatId: string;
    readonly hostId: string | null;
    readonly ownerUserId: string | null;
  },
): ChatRecordRemovalReason | null {
  const { chatId, hostId, ownerUserId } = chat;
  if (!Object.hasOwn(chatRetractions, chatId)) return null;
  let agreed: ChatRecordRemovalReason | null = null;
  for (const [host, byOwner] of Object.entries(chatRetractions[chatId])) {
    if (hostId !== null && host !== hostId) continue;
    for (const [owner, reason] of Object.entries(byOwner)) {
      if (ownerUserId !== null && owner !== ownerUserId) continue;
      if (agreed !== null && agreed !== reason) return null;
      agreed = reason;
    }
  }
  return agreed;
}

/**
 * Why the task retracted the chat a tab binds on `hostId`, or `null` if it did
 * not. Another owner's retraction of the same id says nothing about a tab that
 * names its owner. For one that names none, the owner of the live record on
 * that host decides, else only what the retractions of all owners agree on.
 */
export function chatRetractionReason(
  state: Pick<OpenEpicState, "chatRetractions" | "chats">,
  chat: {
    readonly chatId: string;
    readonly hostId: string;
    readonly ownerUserId: string | null;
  },
): ChatRecordRemovalReason | null {
  const { chatId, hostId, ownerUserId } = chat;
  const live = Object.hasOwn(state.chats.byId, chatId)
    ? state.chats.byId[chatId]
    : null;
  return agreedChatRetraction(state.chatRetractions, {
    chatId,
    hostId,
    ownerUserId: ownerUserId ?? (live?.hostId === hostId ? live.userId : null),
  });
}
