import {
  readFocusedHostNotificationPresence,
  subscribeHostNotificationPresence,
} from "@/lib/notifications/notification-presence";
import { use, useEffect, useState, useSyncExternalStore } from "react";
import type {
  ChatHistoryFact,
  ChatOldHistory,
} from "@traycer/protocol/host/epic/chat-records";
import {
  OpeningBotContext,
  PublishedCloudChatHistoryContext,
  useResolvedChatHistoryFact,
  type OpeningBot,
} from "@/components/courier/chat-history-fact";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { taskChatRole } from "@/components/task-bots/chat-rows";
import { useEpicStore, useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { chatRowUntold } from "@/lib/chats/chat-row-untold";
import {
  isNewTaskBotPending,
  useNewTaskBotsVersion,
} from "@/lib/bots-in-tasks/new-task-bot";
import { useHostRunsOlderTraycer } from "@/lib/bots-in-tasks/older-computer";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  useCourierDetailedView,
  useCourierViewChoice,
  useDefaultDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import {
  isTailHydrated,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";

export { OpeningBotContext, type OpeningBot };

/** The prompts of a box too narrow for the full one: a thread's, and an unnamed bot's. */
export const NARROW_THREAD_PLACEHOLDER = "Reply in this thread…";
export const NARROW_BOT_PLACEHOLDER = "Message this bot…";

/**
 * Whether this task's GUI chat is drawn as a conversation: a bot's chat or a
 * thread of one. A child agent's chat keeps the full transcript, and so does
 * any chat drawn with no task open, and a chat with no stated kind, which
 * opens in the classic view until its host labels it.
 *
 * A new task's first chat, made by this window on this host in this task
 * (`new-task-bot.ts`), is its bot before its record arrives: its host makes
 * it the task's bot, so its first paint is already the conversation. The
 * chat's host is the tile's, or with no tile the task's. Before its task
 * opens, and while its record is still absent from an open task, it is drawn
 * from its first message (`OpeningBotContext`), from the press. A host on an
 * older Traycer labels no chat, so there it waits for the record like any
 * other. Once the record is here it decides.
 */
export function useIsCourierChat(chatId: string): boolean {
  const createdHere = useChatCreatedHere(chatId);
  useNewTaskBotsVersion();
  const tabHostId = use(TabHostContext);
  const laneHostId = useEpicSessionHostId();
  const laneHostRunsOlder = useHostRunsOlderTraycer(laneHostId ?? "");
  const openingBot = use(OpeningBotContext);
  const openingHostRunsOlder = useHostRunsOlderTraycer(
    openingBot?.hostId ?? "",
  );
  const opening = openingBot?.chatId === chatId && !openingHostRunsOlder;
  const cloudContext = use(PublishedCloudChatHistoryContext);
  const cloudCourier =
    cloudContext !== null &&
    cloudContext.chatId === chatId &&
    (cloudContext.chatKind === "bot" ||
      cloudContext.chatKind === "thread" ||
      cloudContext.threadOf !== undefined);
  return useMaybeEpicStore((s) => {
    if (!Object.hasOwn(s.chats.byId, chatId)) {
      return (
        opening ||
        cloudCourier ||
        (!laneHostRunsOlder &&
          isNewTaskBotPending(tabHostId ?? laneHostId, s.epicId, chatId))
      );
    }
    const role = taskChatRole(s, chatId);
    if (role !== "bot" && role !== "thread") return false;
    const chat = s.chats.byId[chatId];
    return (
      createdHere || chat.chatKind !== undefined || chat.threadOf !== undefined
    );
  }, opening || cloudCourier);
}

/**
 * What a narrow message box says in a bot's chat or a thread, naming where
 * the message goes; `null` for any other chat, or with no task open.
 */
export function useCourierNarrowPlaceholder(chatId: string): string | null {
  return useMaybeEpicStore((s) => {
    const role = taskChatRole(s, chatId);
    if (role === "thread") return NARROW_THREAD_PLACEHOLDER;
    if (role !== "bot") return null;
    const title = s.chats.byId[chatId].title;
    return title.length === 0 ? NARROW_BOT_PLACEHOLDER : `Message ${title}…`;
  }, null);
}

/**
 * The old conversation a chat's list draws: only a chat drawn as a
 * conversation folds one, and only when its history fact is `unfolded` or
 * `folded`.
 */
export function useDrawnOldHistory(
  chatId: string,
  courierSkin: boolean,
): ChatOldHistory | null {
  const history = useResolvedChatHistoryFact(chatId);
  if (!courierSkin || history === null) return null;
  return history.state === "unfolded" || history.state === "folded"
    ? history
    : null;
}

/**
 * Whether this chat draws as a conversation: a bot's chat or thread this
 * device does not show in Detailed view, once its history is settled (`pending`
 * and `unavailable` select neither view).
 */
export function useCourierChatSkin(chatId: string): boolean {
  const courierChat = useIsCourierChat(chatId);
  const detailed = useCourierDetailedView(chatId);
  const history = useResolvedChatHistoryFact(chatId);
  const chosen = useCourierViewChoice(chatId) !== null;
  if (!viewSelectable(history, chosen)) return false;
  return courierChat && !detailed;
}

/**
 * A live transcript can beat the task's first record list. Until the row
 * arrives, mounting the classic list would show a bot's full transcript
 * and then replace it. A new task already knows its first bot, even when
 * the person started it in Detailed view.
 */
export function useChatViewPending(
  chatId: string,
  courierChat: boolean,
): boolean {
  return useMaybeEpicStore(
    (s) =>
      !courierChat && s.chatRecordListReaders > 0 && chatRowUntold(s, chatId),
    false,
  );
}

/**
 * What the app waits for before it can say which view this chat shows. The
 * `list` of the task's chats is being read, and says whether the chat is a
 * bot's. The `answer` is what the chat's own first answer brings or is soon
 * followed by: a bot's history, which decides whether it draws as a
 * conversation, or that list where the tile does not wait for it. `null` once
 * it can say, and where the person keeps bots in Detailed view, which neither
 * changes.
 */
export function useCourierViewWait(chatId: string): "list" | "answer" | null {
  const courierChat = useIsCourierChat(chatId);
  const listRead = useChatViewPending(chatId, courierChat);
  const untold = useMaybeEpicStore(
    (s) => !courierChat && chatRowUntold(s, chatId),
    false,
  );
  const onTaskHost = use(TabHostContext) === useEpicSessionHostId();
  const history = useResolvedChatHistoryFact(chatId);
  const choice = useCourierViewChoice(chatId);
  const byDefault = useDefaultDetailedView();
  if (choice === "detailed" || (choice === null && byDefault)) return null;
  if (untold) return listRead && onTaskHost ? "list" : "answer";
  return courierChat && choice === null && history?.state === "pending"
    ? "answer"
    : null;
}

/**
 * Whether this bot's chat offers the switch between its conversation and
 * Detailed view. An old chat nothing has been sent in since the update does
 * not while it shows its conversation, which draws the same classic rows as
 * the Detailed view until the person writes again; one kept in Detailed view
 * keeps the way back.
 */
export function useCourierViewSwitchOffered(chatId: string): boolean {
  const courierChat = useIsCourierChat(chatId);
  const detailed = useCourierDetailedView(chatId);
  const history = useResolvedChatHistoryFact(chatId);
  const chosen = useCourierViewChoice(chatId) !== null;
  if (!viewSelectable(history, chosen)) return false;
  return courierChat && (detailed || history?.state !== "unfolded");
}

/**
 * Whether a view can be selected for this chat: never under an `unavailable`
 * history, and under a `pending` one only when the person chose a view.
 */
function viewSelectable(
  history: ChatHistoryFact | null,
  chosen: boolean,
): boolean {
  if (history?.state === "unavailable") return false;
  return history?.state !== "pending" || chosen;
}

/**
 * Whether this is a bot's chat that, as loaded here, holds nothing yet: a
 * view picked in it is also this device's default view. A published copy whose
 * record the task does not hold is a bot's when its summary says so.
 */
export function useIsUnwrittenBot(
  chatId: string,
  loaded: boolean,
  hasMessages: boolean,
): boolean {
  const cloudContext = use(PublishedCloudChatHistoryContext);
  const cloudBot =
    cloudContext !== null &&
    cloudContext.chatId === chatId &&
    cloudContext.chatKind === "bot" &&
    cloudContext.threadOf === undefined;
  const bot = useMaybeEpicStore(
    (s) =>
      Object.hasOwn(s.chats.byId, chatId)
        ? taskChatRole(s, chatId) === "bot"
        : cloudBot,
    cloudBot,
  );
  return bot && loaded && !hasMessages;
}

/**
 * Whether the eye floating over this chat's conversation is drawn
 * (`CourierFloatingEye`): where the switch is
 * offered, once the chat is loaded, and the chat holds messages or is a bot
 * nothing has been written in yet, and always while it is in Detailed view,
 * which the eye is the way out of. The same on a phone, the chat its header
 * is for included: the drawer's menu holds the switch as well.
 */
export function useCourierViewEyeShown(
  chatId: string,
  loaded: boolean,
  hasMessages: boolean,
): boolean {
  const offered = useCourierViewSwitchOffered(chatId);
  const detailed = useCourierDetailedView(chatId);
  const unwrittenBot = useIsUnwrittenBot(chatId, loaded, hasMessages);
  return offered && loaded && (hasMessages || detailed || unwrittenBot);
}

/**
 * Whose chat a tile shows: the computer that owns it (for a published copy
 * the owner's computer, not the one serving the copy) and the person who owns
 * it; `null` where the tile does not know.
 */
export interface TileChatOwner {
  readonly hostId: string | null;
  readonly userId: string | null;
}

/**
 * Whether the tile heads its chat with `CourierThreadHeader`: the open task
 * holds the chat with the bot it is a thread of, and that record is the
 * tile's chat. A record of another computer or another person with the same
 * id is another chat; an owner either side does not know does not tell them
 * apart.
 */
export function hasThreadHeader(
  s: Pick<OpenEpicState, "chats">,
  chatId: string,
  owner: TileChatOwner,
): boolean {
  if (!Object.hasOwn(s.chats.byId, chatId)) return false;
  const chat = s.chats.byId[chatId];
  if (chat.threadOf === undefined) return false;
  return (
    sameOrUnknown(chat.hostId, owner.hostId) &&
    sameOrUnknown(chat.userId, owner.userId)
  );
}

function sameOrUnknown(held: string | null, expected: string | null): boolean {
  return held === null || expected === null || held === expected;
}

/**
 * While a bot's chat or a thread is on screen, in either view, with its
 * transcript loaded through its newest rows, the person has seen it: a live
 * conversation up to its newest change, a copy up to the newest message it
 * holds, which can lag the chat. Nothing is marked while it is loading or
 * failed to load, or from a copy that holds no messages.
 */
export function useMarkCourierChatSeen(input: {
  readonly chatId: string;
  readonly visible: boolean;
  readonly snapshotLoaded: boolean;
  readonly failed: boolean;
  readonly isLiveSession: boolean;
  readonly messages: ReadonlyArray<ChatMessage>;
  /** `null` off the windowed line, where `messages` is the whole transcript. */
  readonly transcriptWindow: TranscriptWindow | null;
}): void {
  const { chatId, visible, transcriptWindow } = input;
  const reading = useSyncExternalStore(
    subscribeHostNotificationPresence,
    () => readFocusedHostNotificationPresence()?.entity.chatId === chatId,
  );
  const loaded =
    input.snapshotLoaded &&
    !input.failed &&
    (transcriptWindow === null || isTailHydrated(transcriptWindow));
  const copyShowsUpTo = input.isLiveSession
    ? null
    : newestMessageAt(input.messages);
  const updatedAt = useEpicStore((s) => {
    const role = taskChatRole(s, chatId);
    return role === "bot" || role === "thread"
      ? s.chats.byId[chatId].updatedAt
      : null;
  });
  const markThreadSeen = useThreadReadStore((state) => state.markThreadSeen);
  const isLiveSession = input.isLiveSession;
  useEffect(() => {
    if (!reading || !visible || !loaded || updatedAt === null) return;
    // The transcript can install its history hold during this commit.
    if (readFocusedHostNotificationPresence()?.entity.chatId !== chatId) return;
    // A copy with no messages shows nothing the person could have read.
    if (!isLiveSession && copyShowsUpTo === null) return;
    markThreadSeen(
      chatId,
      copyShowsUpTo === null ? updatedAt : Math.min(copyShowsUpTo, updatedAt),
    );
  }, [
    chatId,
    copyShowsUpTo,
    isLiveSession,
    loaded,
    markThreadSeen,
    reading,
    updatedAt,
    visible,
  ]);
}

/**
 * What was new in this conversation when it last came on screen: after what
 * the person had seen, up to where the conversation stood. Held while it
 * stays there, so the New divider stays put and what arrives while the person
 * watches is not new; gone the next time it is shown. `null` while it is off
 * screen, and for a conversation never seen or with no record on this device.
 */
export function useCourierUnseenOnShow(
  chatId: string,
  bot: boolean,
): CourierUnseen | null {
  const paneVisible = usePaneVisible();
  const tabSelected = useTabBodySelected();
  const shown = paneVisible && tabSelected;
  const viewer = useThreadReadStore((state) => state.viewerId);
  const lastSeenAt = useThreadReadStore((state) =>
    Object.hasOwn(state.byChatId, chatId)
      ? state.byChatId[chatId].lastSeenAt
      : null,
  );
  const updatedAt = useMaybeEpicStore(
    (s) =>
      bot && Object.hasOwn(s.chats.byId, chatId)
        ? s.chats.byId[chatId].updatedAt
        : null,
    null,
  );
  // A receipt can advance before the tile learns that this is a bot.
  // Take the read mark on show and fill in the upper bound only once.
  const capture = (after: number | null) => ({
    viewer,
    chatId,
    shown,
    after,
    unseen:
      !shown || after === null || after === 0 || updatedAt === null
        ? null
        : { after, upTo: updatedAt },
  });
  const [held, setHeld] = useState(() => capture(lastSeenAt));
  if (
    held.viewer !== viewer ||
    held.chatId !== chatId ||
    held.shown !== shown
  ) {
    setHeld(capture(lastSeenAt));
  } else if (
    shown &&
    held.after !== null &&
    held.after !== 0 &&
    held.unseen === null &&
    updatedAt !== null
  ) {
    setHeld(capture(held.after));
  }
  return bot ? held.unseen : null;
}

/** Bubbles sent after `after` and by `upTo` are new. */
export interface CourierUnseen {
  readonly after: number;
  readonly upTo: number;
}

/** When the newest of `messages` was written, or `null` for none. */
function newestMessageAt(messages: ReadonlyArray<ChatMessage>): number | null {
  if (messages.length === 0) return null;
  const last = messages[messages.length - 1];
  return last.role === "user"
    ? (last.sentAt ?? last.createdAt)
    : (last.completedAt ?? last.createdAt);
}

/** Whether a conversation has anything in it, loaded here or not. */
export function courierHasMessages(
  messages: ReadonlyArray<ChatMessage>,
  transcriptWindow: TranscriptWindow | null,
): boolean {
  return messages.length > 0 || (transcriptWindow?.rowCount ?? 0) > 0;
}
