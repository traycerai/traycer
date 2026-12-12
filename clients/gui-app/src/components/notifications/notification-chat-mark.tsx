import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { chatRow, taskChatRole } from "@/components/task-bots/chat-rows";
import {
  taskChatMarkKind,
  type TaskChatMarkKind,
} from "@/components/task-bots/task-chat-mark";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import type { NotificationPayload } from "@/lib/notifications/payload";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

/** The chat of a task a notification is about. */
export interface NotificationChat {
  readonly epicId: string;
  readonly chatId: string;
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
    case "approval":
      if (payload.epicId === undefined || payload.chatId === undefined) {
        return null;
      }
      return { epicId: payload.epicId, chatId: payload.chatId };
    case "interview":
    case "feedbackDraft":
      return { epicId: payload.epicId, chatId: payload.chatId };
    case "artifact":
    case "browserSession":
    case "epic":
    case "hostSurface":
    case "session":
    case "terminal":
      return null;
  }
}

/**
 * The mark `chatId` wears in its task, by the one decider every task surface
 * uses, read the way `TaskChatMark` reads it.
 */
function openTaskChatMarkKind(
  state: OpenEpicState,
  chatId: string,
): TaskChatMarkKind | null {
  return taskChatMarkKind({
    record: chatRow(state.chats.byId, chatId),
    ownerUserId: null,
    role: taskChatRole(state, chatId),
    lineage: true,
  });
}

/**
 * Whether `chat` has a mark now. Only a task open in this window holds its
 * chats' records, so a chat of any other task has none.
 */
export function notificationChatHasMark(chat: NotificationChat): boolean {
  const handle = getOpenEpicRegistry().peek(chat.epicId);
  if (handle === null) return false;
  return openTaskChatMarkKind(handle.store.getState(), chat.chatId) !== null;
}

function useOpenTaskHandle(epicId: string): OpenEpicStoreHandle | null {
  const registry = getOpenEpicRegistry();
  const subscribe = useCallback(
    (onChange: () => void) => registry.subscribe(onChange),
    [registry],
  );
  const read = useCallback(() => registry.peek(epicId), [registry, epicId]);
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
      className="absolute -right-1.5 -bottom-1.5 flex size-3.5 items-center justify-center rounded-full bg-popover"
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
  const handle = useOpenTaskHandle(props.chat?.epicId ?? "");
  if (props.chat === null || handle === null) return props.fallback;
  return (
    <EpicSessionContext.Provider value={handle}>
      <OpenTaskChatMark
        chatId={props.chat.chatId}
        className={props.className}
        badge={props.badge}
        fallback={props.fallback}
      />
    </EpicSessionContext.Provider>
  );
}

function OpenTaskChatMark(props: {
  readonly chatId: string;
  readonly className: string;
  readonly badge: ReactNode;
  readonly fallback: ReactNode;
}): ReactNode {
  const { chatId } = props;
  const kind = useMaybeEpicStore(
    useCallback(
      (state: OpenEpicState) => openTaskChatMarkKind(state, chatId),
      [chatId],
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
        chatId={chatId}
        className={props.className}
        fallback={props.fallback}
      />
      {props.badge}
    </span>
  );
}
