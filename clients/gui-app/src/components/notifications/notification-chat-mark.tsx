import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import {
  taskChatMarkKind,
  type TaskChatMarkKind,
  type TaskChatMarkState,
} from "@/components/task-bots/task-chat-mark";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { HostNotificationChatSender } from "@traycer/protocol/host/notifications/payloads";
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
   * notification's own binding, else its sender's), else `null`. Never the
   * host that sent the notification, which can be another one.
   */
  readonly hostId: string | null;
  /** Who the row says it is from, or `null` for a row that says nothing. */
  readonly sender: HostNotificationChatSender | null;
}

/**
 * The chat a notification is about, with the sender its row carries, or
 * `null` for one about anything else: a task, a terminal, a sandbox, a pull
 * request, a host operation. A prompt names no host of its own, so its
 * sender's is the one it has.
 */
export function notificationChatOf(
  payload: NotificationPayload | null,
  sender: HostNotificationChatSender | null,
): NotificationChat | null {
  if (payload === null) return null;
  const senderHostId = sender?.hostId ?? null;
  switch (payload.kind) {
    case "chat":
      if (payload.chatId === undefined) return null;
      return {
        epicId: payload.epicId,
        chatId: payload.chatId,
        hostId: payload.hostId ?? senderHostId,
        sender,
      };
    case "approval":
      if (payload.epicId === undefined || payload.chatId === undefined) {
        return null;
      }
      return {
        epicId: payload.epicId,
        chatId: payload.chatId,
        hostId: senderHostId,
        sender,
      };
    case "interview":
    case "feedbackDraft":
      return {
        epicId: payload.epicId,
        chatId: payload.chatId,
        hostId: senderHostId,
        sender,
      };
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
  chat: Pick<NotificationChat, "chatId" | "hostId">,
): TaskChatMarkKind | null {
  return taskChatMarkKind(state, {
    chatId: chat.chatId,
    ownerUserId: null,
    hostId: chat.hostId,
  });
}

/**
 * The mark a notification's chat wears, or `null` when it has none here: the
 * chat's live record where this window holds it, by the one decider every
 * task surface uses, else the sender its row carries. This is the one place a
 * notification looks its chat up: only a task with a live session in this
 * window holds its chats' records.
 */
export function notificationChatMarkKind(
  chat: NotificationChat,
): TaskChatMarkKind | null {
  const handle = getOpenEpicRegistry().peek(chat.epicId);
  const live =
    handle === null ? null : chatMarkKindIn(handle.store.getState(), chat);
  return live ?? senderMarkOf(chat.sender)?.kind ?? null;
}

/** The mark a row's sender draws without the chat's record. */
type SenderMark =
  | {
      readonly kind: "bot";
      readonly botChatId: string;
      readonly appearance: ChatAppearance | null;
    }
  | { readonly kind: "thread" }
  | { readonly kind: "agent" };

/**
 * A bot is drawn only with its face known: a sender whose bot is `null` has
 * none to draw, and the chat id alone would draw a face it may not have.
 */
function senderMarkOf(
  sender: HostNotificationChatSender | null,
): SenderMark | null {
  if (sender === null) return null;
  switch (sender.chatKind) {
    case "bot":
      return sender.bot === null
        ? null
        : {
            kind: "bot",
            botChatId: sender.bot.chatId,
            appearance: sender.bot.appearance,
          };
    case "thread":
      return { kind: "thread" };
    case "agent":
      return { kind: "agent" };
  }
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
  readonly mark: SenderMark;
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
