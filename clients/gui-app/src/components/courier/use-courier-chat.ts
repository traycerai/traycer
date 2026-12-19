import {
  readFocusedHostNotificationPresence,
  subscribeHostNotificationPresence,
} from "@/lib/notifications/notification-presence";
import {
  createContext,
  use,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { taskChatRole } from "@/components/task-bots/chat-rows";
import { useEpicStore, useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import {
  isNewTaskBotPending,
  useNewTaskBotsVersion,
} from "@/lib/bots-in-tasks/new-task-bot";
import { useHostRunsOlderTraycer } from "@/lib/bots-in-tasks/older-computer";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  isTailHydrated,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";

/**
 * A new task's first chat drawn before its task opens, from the message Send
 * saved: the chat, and the host it was sent to.
 */
export interface OpeningBot {
  /** Only images in this window's own first message may reuse their paste previews. */
  readonly previews?: {
    readonly messageId: string;
    readonly urls: ReadonlyMap<string, string>;
  } | null;
  readonly chatId: string;
  readonly hostId: string;
}

/** The new task's first chat drawn here before its task opens, or `null`. */
export const OpeningBotContext = createContext<OpeningBot | null>(null);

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
 * opens, it is drawn from its first message (`OpeningBotContext`), from the
 * press. A host on an older Traycer labels no chat, so there it waits for
 * the record like any other. Once the record is here it decides.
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
  return useMaybeEpicStore((s) => {
    if (!Object.hasOwn(s.chats.byId, chatId)) {
      return (
        !laneHostRunsOlder &&
        isNewTaskBotPending(tabHostId ?? laneHostId, s.epicId, chatId)
      );
    }
    const role = taskChatRole(s, chatId);
    if (role !== "bot" && role !== "thread") return false;
    const chat = s.chats.byId[chatId];
    return (
      createdHere || chat.chatKind !== undefined || chat.threadOf !== undefined
    );
  }, opening);
}

/**
 * What a narrow message box says in a bot's chat or a thread, naming where
 * the message goes; `null` for any other chat, or with no task open.
 */
export function useCourierNarrowPlaceholder(chatId: string): string | null {
  return useMaybeEpicStore((s) => {
    const role = taskChatRole(s, chatId);
    if (role === "thread") return "Reply in this thread…";
    if (role !== "bot") return null;
    const title = s.chats.byId[chatId].title;
    return title.length === 0 ? "Message this bot…" : `Message ${title}…`;
  }, null);
}

function oldHistoryOf(
  state: OpenEpicState,
  chatId: string,
): ChatOldHistory | null {
  if (!Object.hasOwn(state.chats.byId, chatId)) return null;
  return state.chats.byId[chatId].oldHistory ?? null;
}

/**
 * The old conversation the open task's record says this chat holds, or `null`
 * when it says none: the cut its view draws.
 */
function useChatOldHistory(chatId: string): ChatOldHistory | null {
  const state = useMaybeEpicStore(
    (s) => oldHistoryOf(s, chatId)?.state ?? null,
    null,
  );
  const messageId = useMaybeEpicStore((s) => {
    const oldHistory = oldHistoryOf(s, chatId);
    return oldHistory?.state === "folded" ? oldHistory.messageId : null;
  }, null);
  const at = useMaybeEpicStore((s) => {
    const oldHistory = oldHistoryOf(s, chatId);
    return oldHistory?.state === "folded" ? oldHistory.at : null;
  }, null);
  return useMemo((): ChatOldHistory | null => {
    if (state === null) return null;
    if (state !== "folded") return { version: 1, state };
    if (messageId === null || at === null) return null;
    return { version: 1, state, messageId, at };
  }, [at, messageId, state]);
}

/**
 * The old conversation a chat's list draws: only a chat drawn as a
 * conversation folds one, and one its host says never folds draws none.
 */
export function useDrawnOldHistory(
  chatId: string,
  courierSkin: boolean,
): ChatOldHistory | null {
  const oldHistory = useChatOldHistory(chatId);
  return courierSkin && oldHistory?.state !== "never" ? oldHistory : null;
}

/**
 * Whether this chat draws as a conversation: a bot's chat this device does
 * not keep in Detailed view.
 */
export function useCourierChatSkin(chatId: string): boolean {
  const courierChat = useIsCourierChat(chatId);
  const detailed = useCourierDetailedView(chatId);
  return courierChat && !detailed;
}

/**
 * A live transcript can beat the task's first record list. Until the row
 * arrives, mounting the classic list would show a bot's full transcript
 * and then replace it. A new task already knows its first bot, even when
 * the person started it in Detailed view.
 *
 * A list of unarchived chats may leave this one out because it is archived,
 * so under that coverage the list's answer, its failure or its readers say
 * nothing about the chat: the wait ends only when the row arrives, or when a
 * retraction or an `absent` read says no row is coming. A read that failed
 * keeps it waiting.
 */
export function useChatViewPending(
  chatId: string,
  courierChat: boolean,
): boolean {
  return useMaybeEpicStore(
    (s) =>
      !courierChat &&
      !Object.hasOwn(s.chats.byId, chatId) &&
      (s.chatListCoverage === "whole"
        ? s.chatRecordListReaders > 0 &&
          !s.chatRecordListAuthoritative &&
          !s.chatRecordListFailed
        : !s.absentIds.has(chatId) &&
          !Object.hasOwn(s.chatRetractions, chatId)),
    false,
  );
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
  const unfolded = useMaybeEpicStore(
    (s) => oldHistoryOf(s, chatId)?.state === "unfolded",
    false,
  );
  return courierChat && (detailed || !unfolded);
}

/**
 * Whether this is a bot's chat that, as loaded here, holds nothing yet: a
 * view picked in it is also the view the bots made after it start in.
 */
export function useIsUnwrittenBot(
  chatId: string,
  loaded: boolean,
  hasMessages: boolean,
): boolean {
  const bot = useMaybeEpicStore(
    (s) => taskChatRole(s, chatId) === "bot",
    false,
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
export function useCourierUnseenOnShow(chatId: string): CourierUnseen | null {
  const paneVisible = usePaneVisible();
  const tabSelected = useTabBodySelected();
  const shown = paneVisible && tabSelected;
  const lastSeenAt = useThreadReadStore((state) =>
    Object.hasOwn(state.byChatId, chatId)
      ? state.byChatId[chatId].lastSeenAt
      : null,
  );
  const updatedAt = useMaybeEpicStore(
    (s) =>
      Object.hasOwn(s.chats.byId, chatId)
        ? s.chats.byId[chatId].updatedAt
        : null,
    null,
  );
  const unseen = (): CourierUnseen | null =>
    !shown || lastSeenAt === null || lastSeenAt === 0 || updatedAt === null
      ? null
      : { after: lastSeenAt, upTo: updatedAt };
  const [held, setHeld] = useState(() => ({ shown, unseen: unseen() }));
  if (held.shown !== shown) {
    setHeld({ shown, unseen: unseen() });
  }
  return held.unseen;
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
