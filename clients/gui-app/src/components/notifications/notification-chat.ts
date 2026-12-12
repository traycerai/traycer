import {
  taskChatMarkKind,
  type TaskChatMarkKind,
  type TaskChatMarkState,
} from "@/components/task-bots/task-chat-mark";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { NotificationPayload } from "@/lib/notifications/payload";

/** The chat of a task a notification is about. */
export interface NotificationChat {
  readonly epicId: string;
  readonly chatId: string;
  /**
   * The host that serves the chat, where the notification names it (a chat
   * notification's own binding), else `null`. Never the host that sent the
   * notification, which can be another one.
   */
  readonly hostId: string | null;
}

/**
 * The chat a notification is about, or `null` for one about anything else:
 * a task, a terminal, a sandbox, a pull request, a host operation.
 */
export function notificationChatOf(
  payload: NotificationPayload | null,
): NotificationChat | null {
  if (payload === null) return null;
  switch (payload.kind) {
    case "chat":
      if (payload.chatId === undefined) return null;
      return {
        epicId: payload.epicId,
        chatId: payload.chatId,
        hostId: payload.hostId ?? null,
      };
    case "approval":
      if (payload.epicId === undefined || payload.chatId === undefined) {
        return null;
      }
      return { epicId: payload.epicId, chatId: payload.chatId, hostId: null };
    case "interview":
    case "feedbackDraft":
      return { epicId: payload.epicId, chatId: payload.chatId, hostId: null };
    case "artifact":
    case "browserSession":
    case "epic":
    case "hostSurface":
    case "session":
    case "terminal":
      return null;
  }
}

/** The mark `chat` wears in the task whose store state is `state`. */
export function chatMarkKindIn(
  state: TaskChatMarkState,
  chat: NotificationChat,
): TaskChatMarkKind | null {
  return taskChatMarkKind(state, {
    chatId: chat.chatId,
    ownerUserId: null,
    hostId: chat.hostId,
  });
}

/**
 * The mark a notification's chat wears, by the one decider every task surface
 * uses, or `null` when it has none here. This is the one place a notification
 * looks its chat up: only a task with a live session in this window holds its
 * chats' records, so a chat of any other task gives `null`.
 */
export function notificationChatMarkKind(
  chat: NotificationChat,
): TaskChatMarkKind | null {
  const handle = getOpenEpicRegistry().peek(chat.epicId);
  if (handle === null) return null;
  return chatMarkKindIn(handle.store.getState(), chat);
}
