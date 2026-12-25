import {
  isEarlierMoveClose,
  useChatLiveMove,
} from "@/lib/chats/chat-live-move-state";
import { CHAT_MOVE_FAILED } from "@/lib/chats/fatal-close-copy";
import type { ChatTilePreContentSession } from "./chat-tile-runtime-gate";
import type { ChatOfferSource } from "./use-chat-clone-offer";
import { useOpenChangeHost } from "./use-open-change-host";

/**
 * The session as the body of a chat that has not loaded shows it. After a move
 * that failed, the retry moves the chat again: opening it again finds no chat
 * on this host. That new move is a wait until the host has taken it.
 */
export function useChatMovePreContentSession(
  chat: Omit<ChatOfferSource, "sourceHostId">,
  hostId: string | null,
  session: Omit<ChatTilePreContentSession, "changeHost">,
): ChatTilePreContentSession {
  const { epicId, chatId } = chat;
  const openChangeHost = useOpenChangeHost();
  const liveMove = useChatLiveMove(epicId, chatId);
  const { fatalClose } = session;
  if (
    fatalClose?.code !== CHAT_MOVE_FAILED ||
    liveMove === null ||
    liveMove.targetHostId !== hostId
  ) {
    return { ...session, changeHost: null };
  }
  const onRetry = liveMove.retry ?? session.onRetry;
  return isEarlierMoveClose(liveMove, hostId, fatalClose.code)
    ? {
        fatalClose: null,
        connectionStatus: "reconnecting",
        retries: session.retries,
        onRetry,
        changeHost: null,
      }
    : {
        ...session,
        onRetry,
        changeHost:
          liveMove.retry === null
            ? null
            : () =>
                openChangeHost({
                  chat: { ...chat, sourceHostId: liveMove.sourceHostId },
                  name: "",
                  pickedHostId: null,
                }),
      };
}
