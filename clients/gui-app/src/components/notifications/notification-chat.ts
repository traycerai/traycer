import {
  taskChatMarkKind,
  type TaskChatMarkKind,
  type TaskChatMarkState,
} from "@/components/task-bots/task-chat-mark";
import { chatRow } from "@/components/task-bots/chat-rows";
import type { NotificationSenderMark } from "@traycer-clients/shared/notifications/feed-delivery";
import type { HostNotificationChatSender } from "@traycer/protocol/host/notifications/payloads";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  isConnectorsNotice,
  type NotificationPayload,
} from "@/lib/notifications/payload";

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

/** The chat a notification's route names, with the host the route itself names. */
interface NotificationChatTarget {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string | null;
}

/** The target a route names, or `null` when it names no task or no chat. */
function chatTarget(
  epicId: string | undefined,
  chatId: string | undefined,
  hostId: string | null,
): NotificationChatTarget | null {
  return epicId === undefined || chatId === undefined
    ? null
    : { epicId, chatId, hostId };
}

/**
 * The chat a route is about, or `null` for one about anything else: a task,
 * a terminal, a sandbox, a pull request, a host operation. A chat route names
 * its host; a prompt names none; a browser request names the chat that asked.
 */
function notificationChatTargetOf(
  payload: NotificationPayload,
): NotificationChatTarget | null {
  if (isConnectorsNotice(payload)) return null;
  switch (payload.kind) {
    case "chat":
      return chatTarget(payload.epicId, payload.chatId, payload.hostId ?? null);
    case "approval":
    case "interview":
    case "feedbackDraft":
      return chatTarget(payload.epicId, payload.chatId, null);
    case "browserSession":
      return chatTarget(payload.epicId, payload.requestingChatId, null);
    case "artifact":
    case "epic":
    case "hostSurface":
    case "session":
    case "terminal":
    case "a2aReviewQueue":
    case "taskMoveRequest":
    case "sandboxSetup":
      return null;
  }
}

/**
 * The chat a notification is about, with the sender its row carries, or
 * `null` for one about nothing chat-shaped. A route that names no host takes
 * its sender's. A route and a sender that name two different hosts
 * contradict each other, so neither the sender nor its host is used: the
 * chat is marked only by a live record on the route's own host.
 */
export function notificationChatOf(
  payload: NotificationPayload | null,
  sender: HostNotificationChatSender | null,
): NotificationChat | null {
  if (payload === null) return null;
  // A browser request names its chat only through its sender, which says
  // which host that chat is on: without one (an older host) the chat id alone
  // could match another host's chat, so the request is about no chat here.
  if (payload.kind === "browserSession" && sender === null) return null;
  const target = notificationChatTargetOf(payload);
  if (target === null) return null;
  const senderHostId = sender?.hostId ?? null;
  if (
    target.hostId !== null &&
    senderHostId !== null &&
    target.hostId !== senderHostId
  ) {
    return { ...target, sender: null };
  }
  return { ...target, hostId: target.hostId ?? senderHostId, sender };
}

/** The mark `chat` wears in the task whose store state is `state`. */
export function chatMarkKindIn(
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
  return notificationSenderMark(chat)?.kind ?? null;
}

/**
 * The mark a notification's chat wears, with what drawing it needs: the
 * chat's live record where this window holds it, by the same decider as
 * {@link notificationChatMarkKind}, else the sender its row carries. A
 * system notification sends it to the shell, which draws its picture.
 */
export function notificationSenderMark(
  chat: NotificationChat,
): NotificationSenderMark | null {
  const handle = getOpenEpicRegistry().peek(chat.epicId);
  if (handle !== null) {
    const state = handle.store.getState();
    switch (chatMarkKindIn(state, chat)) {
      case "bot":
        return {
          kind: "bot",
          botChatId: chat.chatId,
          appearance:
            chatRow(state.chats.byId, chat.chatId)?.appearance ?? null,
        };
      case "thread":
        return { kind: "thread" };
      case "agent":
        return { kind: "agent" };
      case null:
        break;
    }
  }
  return senderMarkOf(chat.sender);
}

/**
 * The mark a row's sender draws without the chat's record.
 *
 * A bot is drawn only with its face known: a sender whose bot is `null` has
 * none to draw, and the chat id alone would draw a face it may not have.
 */
export function senderMarkOf(
  sender: HostNotificationChatSender | null,
): NotificationSenderMark | null {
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
