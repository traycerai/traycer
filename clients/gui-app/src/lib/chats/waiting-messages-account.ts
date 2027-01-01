import type {
  OpenChatQueuedItem,
  OpenChatQueuedPromptItem,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import { isOptimisticQueuedItem } from "@/stores/chats/optimistic-queue";

/**
 * Moves the person's own waiting Traycer messages to the account the chat was
 * just moved to. The computer keeps a message accepted on Traycer on the
 * account it was accepted for, and leaves these to the app. One accepted on
 * another agent starts on the account the chat names then.
 */
export function moveOwnWaitingMessages(
  store: ChatSessionStoreHandle["store"],
  move: {
    readonly viewerUserId: string | null;
    readonly profileId: string | null;
    /** The message open for editing, which takes its settings when it is saved. */
    readonly exceptQueueItemId: string | null;
  },
): void {
  const { queue, queueSettingsUpdate } = store.getState();
  for (const item of queue.items) {
    if (
      item.queueItemId !== move.exceptQueueItemId &&
      waitsOnAnotherAccount(item, move.viewerUserId, move.profileId)
    )
      queueSettingsUpdate(item.queueItemId, {
        ...item.settings,
        profileId: move.profileId,
      });
  }
}

function waitsOnAnotherAccount(
  item: OpenChatQueuedItem,
  viewerUserId: string | null,
  profileId: string | null,
): item is OpenChatQueuedPromptItem {
  return (
    item.kind === "prompt" &&
    item.sender.type === "user" &&
    item.sender.userId === viewerUserId &&
    (item.status === "pending" || item.status === "paused") &&
    !isOptimisticQueuedItem(item) &&
    item.settings.harnessId === "traycer" &&
    item.settings.profileId !== profileId
  );
}
