import { act } from "@testing-library/react";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";

/**
 * The reads a row's marks come from, written into the real stores the app
 * reads them from: an unread failure of a chat, and a prompt waiting on the
 * person.
 */

/** `chatId` of `epicId` shows an unread app-local failure under `hostId`. */
export function reportChatFailure(
  epicId: string,
  hostId: string,
  chatId: string,
): void {
  act(() => {
    const local = useAppLocalNotificationsStore.getState();
    local.activateIdentity("viewer");
    local.upsert({
      id: `failed-${chatId}`,
      originHostId: hostId,
      updatedAt: 10,
      readAt: null,
      kind: "stream.transport.error",
      sourceRef: null,
      payload: { kind: "chat", epicId, chatId },
      message: "The connection to the chat dropped",
      detail: null,
    });
  });
}

/** `chatId` of `epicId` waits on the person for an approval. */
export function reportChatApproval(epicId: string, chatId: string): void {
  act(() => {
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [], nextCursor: null },
      recent: {
        entries: [
          {
            id: `approval-${chatId}`,
            updatedAt: 10,
            readAt: null,
            kind: "approval.requested",
            sourceRef: `approval-${chatId}`,
            severity: "needs_action",
            outcome: null,
            resolvedAt: null,
            epicId,
            chatId,
            payload: {
              kind: "approval",
              epicId,
              chatId,
              chatTitle: "Chat",
              taskTitle: "Task",
              approvalId: `approval-${chatId}`,
            },
          },
        ],
        nextCursor: null,
      },
      summary: { unreadCount: 1, attentionCount: 0 },
    });
  });
}
