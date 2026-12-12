import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import {
  taskChatMarkKind,
  type TaskChatMarkKind,
  type TaskChatMarkState,
} from "@/components/task-bots/task-chat-mark";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import type { NotificationPayload } from "@/lib/notifications/payload";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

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
function chatMarkKindIn(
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

/**
 * The live session of task `epicId`, or `null`. The session itself is the
 * snapshot, so a session replaced by another hands its readers the new one.
 */
function useOpenTaskHandle(epicId: string | null): OpenEpicStoreHandle | null {
  const subscribe = useCallback(
    (onChange: () => void) => getOpenEpicRegistry().subscribe(onChange),
    [],
  );
  const read = useCallback(
    () => (epicId === null ? null : getOpenEpicRegistry().peek(epicId)),
    [epicId],
  );
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * The disc a notification's own glyph sits on at a chat mark's lower right,
 * filled with the list's surface so the glyph reads over the mark.
 */
export function NotificationMarkBadge(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span
      data-testid="notification-mark-badge"
      className="absolute -right-2 -bottom-2 flex size-3 items-center justify-center rounded-full bg-popover"
    >
      {props.children}
    </span>
  );
}

/**
 * A notification's leading mark: its chat's bot mascot, thread mark or
 * worker mark, with `badge` (the notification's own glyph, small) on its
 * corner, so what happened stays beside who it happened to. `fallback`, the
 * notification's own glyph at full size, for a notification about no chat and
 * for a chat whose task is not open in this window.
 */
export function NotificationChatMark(props: {
  readonly chat: NotificationChat | null;
  readonly className: string;
  readonly badge: ReactNode;
  readonly fallback: ReactNode;
}): ReactNode {
  const handle = useOpenTaskHandle(props.chat?.epicId ?? null);
  if (props.chat === null || handle === null) return props.fallback;
  return (
    <EpicSessionContext.Provider value={handle}>
      <OpenTaskChatMark
        chat={props.chat}
        className={props.className}
        badge={props.badge}
        fallback={props.fallback}
      />
    </EpicSessionContext.Provider>
  );
}

/** {@link NotificationChatMark} inside the session of the chat's task. */
function OpenTaskChatMark(props: {
  readonly chat: NotificationChat;
  readonly className: string;
  readonly badge: ReactNode;
  readonly fallback: ReactNode;
}): ReactNode {
  const { epicId, chatId, hostId } = props.chat;
  const kind = useMaybeEpicStore(
    useCallback(
      (state: TaskChatMarkState) =>
        chatMarkKindIn(state, { epicId, chatId, hostId }),
      [epicId, chatId, hostId],
    ),
    null,
  );
  if (kind === null) return props.fallback;
  return (
    <span
      className="relative inline-flex shrink-0"
      data-testid="notification-chat-mark"
      data-chat-mark={kind}
    >
      <TaskChatMark
        chat={{ chatId, ownerUserId: null, hostId }}
        className={props.className}
        fallback={props.fallback}
      />
      {props.badge}
    </span>
  );
}
