import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import type { TaskChatMarkState } from "@/components/task-bots/task-chat-mark";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import type { HostNotificationChatSender } from "@traycer/protocol/host/notifications/payloads";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  chatMarkKindIn,
  senderMarkOf,
  type NotificationChat,
} from "@/components/notifications/notification-chat";
import type { NotificationSenderMark } from "@traycer-clients/shared/notifications/feed-delivery";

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
 * corner, so what happened stays beside who it happened to. The chat's live
 * record decides where this window holds it, else the row's sender.
 * `fallback`, the notification's own glyph at full size, for a notification
 * about no chat and for a chat neither decides.
 */
export function NotificationChatMark(props: {
  readonly chat: NotificationChat | null;
  readonly className: string;
  readonly badge: ReactNode;
  readonly fallback: ReactNode;
}): ReactNode {
  const handle = useOpenTaskHandle(props.chat?.epicId ?? null);
  if (props.chat === null) return props.fallback;
  const fromSender = (
    <SenderChatMark
      sender={props.chat.sender}
      className={props.className}
      badge={props.badge}
      fallback={props.fallback}
    />
  );
  if (handle === null) return fromSender;
  return (
    <EpicSessionContext.Provider value={handle}>
      <OpenTaskChatMark
        chat={props.chat}
        className={props.className}
        badge={props.badge}
        fallback={props.fallback}
        unmarked={fromSender}
      />
    </EpicSessionContext.Provider>
  );
}

/**
 * The mark a row's sender draws, with no live record to read the chat from;
 * `fallback` for a sender that draws none.
 */
function SenderChatMark(props: {
  readonly sender: HostNotificationChatSender | null;
  readonly className: string;
  readonly badge: ReactNode;
  readonly fallback: ReactNode;
}): ReactNode {
  const mark = senderMarkOf(props.sender);
  if (mark === null) return props.fallback;
  return (
    <span
      className="relative inline-flex shrink-0"
      data-testid="notification-chat-mark"
      data-chat-mark={mark.kind}
    >
      <SenderMarkIcon mark={mark} className={props.className} />
      {props.badge}
    </span>
  );
}

function SenderMarkIcon(props: {
  readonly mark: NotificationSenderMark;
  readonly className: string;
}): ReactNode {
  switch (props.mark.kind) {
    case "bot":
      return (
        <BotMascot
          chatId={props.mark.botChatId}
          appearance={props.mark.appearance}
        />
      );
    case "thread":
      return <ThreadMark className={props.className} />;
    case "agent":
      return <WorkerMark className={props.className} />;
  }
}

/**
 * {@link NotificationChatMark} inside the session of the chat's task;
 * `unmarked` where the task's records give the chat no mark.
 */
function OpenTaskChatMark(props: {
  readonly chat: NotificationChat;
  readonly className: string;
  readonly badge: ReactNode;
  readonly fallback: ReactNode;
  readonly unmarked: ReactNode;
}): ReactNode {
  const { chatId, hostId } = props.chat;
  const kind = useMaybeEpicStore(
    useCallback(
      (state: TaskChatMarkState) => chatMarkKindIn(state, { chatId, hostId }),
      [chatId, hostId],
    ),
    null,
  );
  if (kind === null) return props.unmarked;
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
