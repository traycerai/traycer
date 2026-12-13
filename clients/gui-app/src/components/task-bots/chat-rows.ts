import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  censusOf,
  classifiableChat,
  settledTaskChatRole,
  type TaskChatRole,
} from "@/lib/bots-in-tasks";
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
 * in Threads; an agent, which no panel lists. Any other chat (an artifact's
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
      // Threads groups threads under the task's live bots alone.
      const botId = threadParentId(chat);
      const bot = botId === null ? null : chatRow(state.chats.byId, botId);
      return bot !== null && bot.archivedAt === null ? "threads" : null;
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
 * wear a bot's face, unlike an agent, which the Agents tab lists but which
 * keeps its own status.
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

/** A chat the task panel may have a row for. */
export interface PanelRowRef {
  readonly kind: "chat";
  readonly id: string;
  /**
   * Shown as its published copy, which may be another person's chat with
   * the same id, so only a panel row proves the copy is this task's chat.
   */
  readonly published: boolean;
}

/**
 * Whether the open task's panel has a row for a chat: a bot or a thread. No
 * panel lists a worker. Outside a task's session there is no panel, so no
 * row.
 */
export function useTaskPanelHasRow(row: PanelRowRef): boolean {
  return useMaybeEpicStore((state) => isTaskBotOrThread(state, row.id), false);
}
