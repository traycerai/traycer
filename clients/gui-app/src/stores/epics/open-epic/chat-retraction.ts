import type { ChatRecordRemovalReason } from "@traycer/protocol/host/epic/chat-records";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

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
  if (!Object.hasOwn(state.chatRetractions, chatId)) return null;
  const byHost = state.chatRetractions[chatId];
  if (!Object.hasOwn(byHost, hostId)) return null;
  const byOwner = byHost[hostId];
  if (ownerUserId !== null) {
    return Object.hasOwn(byOwner, ownerUserId) ? byOwner[ownerUserId] : null;
  }
  if (Object.hasOwn(state.chats.byId, chatId)) {
    const live = state.chats.byId[chatId];
    if (live.hostId === hostId && live.userId !== null) {
      return Object.hasOwn(byOwner, live.userId) ? byOwner[live.userId] : null;
    }
  }
  const reasons = Object.values(byOwner);
  if (reasons.length === 0) return null;
  const first = reasons[0];
  return reasons.every((reason) => reason === first) ? first : null;
}
