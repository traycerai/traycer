import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import {
  sameChatIdentity,
  taskChatIdentity,
  threadListedUnderBot,
  type ChatIdentity,
} from "@/components/task-bots/chat-authority";
import {
  botsForPane,
  censusOf,
  classifiableChat,
  isSettledBot,
  settledTaskChatRole,
  type TaskChatRole,
} from "@/lib/bots-in-tasks";
import { threadDisplayTitle } from "@/lib/bots-in-tasks/start-thread";
import { displayTitle } from "@/lib/display-title";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  taskChatCensus,
  uncheckedTaskChatIds,
} from "@/lib/bots-in-tasks/task-chat-census";

export function chatRow(
  chats: Readonly<Record<string, ChatProjection>>,
  chatId: string,
): ChatProjection | null {
  if (!Object.hasOwn(chats, chatId)) return null;
  return chats[chatId];
}

/** The bot a thread belongs to, or null for a chat that is not a thread. */
export function threadParentId(chat: ChatProjection | null): string | null {
  const threadOf = chat?.threadOf;
  if (threadOf === undefined || threadOf.length === 0) return null;
  return threadOf;
}

/**
 * This task chat's role by `settledTaskChatRole`, or `null` when the task
 * holds no such chat.
 */
export function taskChatRole(
  s: Pick<
    OpenEpicState,
    "chats" | "artifacts" | "deletedArtifacts" | "chatMigration"
  >,
  chatId: string,
): TaskChatRole | null {
  if (!Object.hasOwn(s.chats.byId, chatId)) return null;
  const chat = s.chats.byId[chatId];
  const parentId = chat.parentId;
  // Classification reads the census only for this chat's parent, so a
  // census of that one id answers as the whole task's would.
  const census = censusOf({
    chatIds:
      parentId !== null && Object.hasOwn(s.chats.byId, parentId)
        ? [parentId]
        : [],
    artifactIds:
      parentId !== null &&
      (Object.hasOwn(s.artifacts.byId, parentId) ||
        Object.hasOwn(s.deletedArtifacts.byId, parentId))
        ? [parentId]
        : [],
    uncheckedChatIds: uncheckedTaskChatIds(s).includes(chatId) ? [chatId] : [],
  });
  return settledTaskChatRole(classifiableChat(chat), census);
}

/**
 * What a chat is to the task panel: a bot, listed in Bots; a thread, listed
 * under its bot in Bots; an agent, which no panel lists. Any other chat (an artifact's
 * chat, an archived chat) is none of these.
 */
export type TaskPanelChatList = "bots" | "threads" | "agents" | null;

export function taskPanelChatList(
  state: Pick<
    OpenEpicState,
    "chats" | "artifacts" | "deletedArtifacts" | "chatMigration"
  >,
  chatId: string,
): TaskPanelChatList {
  const chat = chatRow(state.chats.byId, chatId);
  if (chat === null || chat.archivedAt !== null) return null;
  const census = taskChatCensus(state);
  switch (settledTaskChatRole(classifiableChat(chat), census)) {
    case "bot":
      return "bots";
    case "thread": {
      // Bots lists threads under the task's listed bots alone: live and
      // settled, not one the host is still moving, and held by the same
      // host and owner where both are known (`threadListedUnderBot`, the
      // list's own rule). The parent is read directly, never through this
      // function, so a record whose thread parent points back at itself, or
      // round a loop, ends here.
      const botId = threadParentId(chat);
      const bot = botId === null ? null : chatRow(state.chats.byId, botId);
      return bot !== null &&
        bot.archivedAt === null &&
        isSettledBot(classifiableChat(bot), census) &&
        threadListedUnderBot(
          { threadOf: botId, hostId: chat.hostId, userId: chat.userId },
          bot,
        )
        ? "threads"
        : null;
    }
    case "agent":
      return "agents";
    case "artifact-chat":
    case null:
      return null;
  }
}

/**
 * Whether the task panel lists a chat as a bot or a thread: the chats that
 * wear a bot's face, unlike a worker, which keeps its own status and shows
 * only in the chips above a composer.
 */
export function isTaskBotOrThread(
  state: Pick<
    OpenEpicState,
    "chats" | "artifacts" | "deletedArtifacts" | "chatMigration"
  >,
  chatId: string,
): boolean {
  const list = taskPanelChatList(state, chatId);
  return list === "bots" || list === "threads";
}

/**
 * Whether someone has written in a thread, which is what the task panel lists:
 * a thread is made untitled and its first message titles it, unless it
 * branched from a message.
 */
export function threadWritten(
  chat: Pick<ChatProjection, "title" | "anchorMessageId">,
): boolean {
  return chat.title.length > 0 || (chat.anchorMessageId ?? "").length > 0;
}

/** A bot or a thread as the task panel's Bots list shows it. */
export interface PanelBotOrThread {
  readonly chat: ChatProjection;
  readonly kind: "bot" | "thread";
  /** As the panel names it. */
  readonly title: string;
}

/**
 * The task panel's Bots list: each bot in the order it was added, followed by
 * the threads listed under it that someone has written in, in the order the
 * panel lists them ({@link compareNewestStarted}).
 */
export function taskPanelBotsAndThreads(
  state: Pick<
    OpenEpicState,
    "chats" | "artifacts" | "deletedArtifacts" | "chatMigration"
  >,
): ReadonlyArray<PanelBotOrThread> {
  const chats = state.chats.allIds.flatMap((id) => {
    const chat = chatRow(state.chats.byId, id);
    return chat === null ? [] : [chat];
  });
  const threadsByBot = new Map<string, ChatProjection[]>();
  for (const chat of chats) {
    const botId = threadParentId(chat);
    if (
      botId === null ||
      taskPanelChatList(state, chat.id) !== "threads" ||
      !threadWritten(chat)
    )
      continue;
    const threads = threadsByBot.get(botId);
    if (threads === undefined) threadsByBot.set(botId, [chat]);
    else threads.push(chat);
  }
  return botsForPane(
    chats.map((chat) => classifiableChat(chat)),
    taskChatCensus(state),
  ).flatMap(({ id }) => {
    const bot = state.chats.byId[id];
    return [
      {
        chat: bot,
        kind: "bot" as const,
        title: displayTitle(bot.title, "bot"),
      },
      ...(threadsByBot.get(id) ?? [])
        .toSorted(compareNewestStarted)
        .map((thread) => ({
          chat: thread,
          kind: "thread" as const,
          // The panel names an untitled thread by its anchor message, which is
          // not read here; it shows the panel's own fallback until its first
          // message titles it.
          title: threadDisplayTitle(thread.title, null),
        })),
    ];
  });
}

/**
 * The order the task panel lists a bot's threads in: by when each was
 * started, newest first, so a thread keeps its place as it is written in.
 */
export function compareNewestStarted(
  left: { readonly id: string; readonly createdAt: number },
  right: { readonly id: string; readonly createdAt: number },
): number {
  if (right.createdAt !== left.createdAt)
    return right.createdAt - left.createdAt;
  if (left.id < right.id) return -1;
  return left.id > right.id ? 1 : 0;
}

/**
 * A chat the task panel may have a row for, as the tile shows it: its id, and
 * the host and owner the tile names, which tell a teammate's chat from the
 * person's own under the same id.
 */
export interface PanelRowRef extends ChatIdentity {
  readonly kind: "chat";
  /**
   * Shown as its published copy, which may be another person's chat with
   * the same id, so only a panel row proves the copy is this task's chat.
   */
  readonly published: boolean;
}

/**
 * Whether a chat has a task panel row a reveal can land on: a bot, which Bots
 * lists; a thread someone has written in or that branched from a message,
 * which Bots lists under its bot (every thread under All threads), unless
 * it is set aside (`threadSetAside`): its row offers Report alone and carries
 * no node a reveal finds. No panel lists a worker. The row must be the one
 * the tile shows (`row`): another person's chat under the same id, a fork of
 * the person's own, has no row here.
 */
export function revealableTaskChat(
  state: Pick<
    OpenEpicState,
    "chats" | "artifacts" | "deletedArtifacts" | "chatMigration"
  >,
  row: ChatIdentity,
  sessionHostId: string | null,
  threadSetAside: (chat: {
    readonly id: string;
    readonly hostId: string | null;
  }) => boolean,
): boolean {
  const chat = chatRow(state.chats.byId, row.id);
  if (
    chat === null ||
    !sameChatIdentity(row, taskChatIdentity(chat, sessionHostId))
  )
    return false;
  const list = taskPanelChatList(state, row.id);
  if (list === "bots") return true;
  if (list !== "threads") return false;
  return (
    threadWritten(chat) && !threadSetAside({ id: chat.id, hostId: chat.hostId })
  );
}

/**
 * Whether the open task's panel has a row a reveal can land on for a tile's
 * chat ({@link revealableTaskChat}). A published copy may be another
 * person's chat under the same id, so no local row proves it. Outside a
 * task's session there is no panel, so no row.
 */
export function useTaskPanelHasRow(row: PanelRowRef): boolean {
  const sessionHostId = useEpicSessionHostId();
  const hostId = useMaybeEpicStore(
    (state) => chatRow(state.chats.byId, row.id)?.hostId ?? null,
    null,
  );
  // The chat's powers as its row reads them, so a set-aside thread, whose
  // row has no node to land on, is offered no reveal.
  const setAside = useChatRowPowers(row.id, hostId) === "set-aside";
  return useMaybeEpicStore(
    (state) =>
      !row.published &&
      revealableTaskChat(state, row, sessionHostId, () => setAside),
    false,
  );
}
