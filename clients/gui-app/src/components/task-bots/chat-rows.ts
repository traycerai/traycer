import { useEpicStore, useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  censusOf,
  classifiableChat,
  classifyTaskChat,
  taskArtifactIds,
} from "@/lib/bots-in-tasks";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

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
 * The bot whose settings a chat's tab opens: the chat itself when the task
 * classifies it as a bot, a thread's bot, and null for any other chat.
 */
export function useSettingsBotChatId(chatId: string): string | null {
  return useEpicStore((state) => {
    const chat = chatRow(state.chats.byId, chatId);
    if (chat === null) return null;
    const parentId = threadParentId(chat);
    if (parentId !== null) return parentId;
    const census = censusOf({
      chatIds: state.chats.allIds,
      terminalAgentIds: state.tuiAgents.allIds,
      artifactIds: taskArtifactIds(state),
    });
    return classifyTaskChat(classifiableChat(chat), census) === "bot"
      ? chat.id
      : null;
  });
}

/**
 * The sidebar list that has a row for a chat: Bots for a bot, Threads for a
 * thread. Any other chat (a bot's agent, an artifact's chat, an archived bot
 * or thread) has no row in the sidebar.
 */
export type TaskPanelChatList = "bots" | "threads" | null;

export function taskPanelChatList(
  state: Pick<
    OpenEpicState,
    "chats" | "tuiAgents" | "artifacts" | "deletedArtifacts"
  >,
  chatId: string,
): TaskPanelChatList {
  const chat = chatRow(state.chats.byId, chatId);
  if (chat === null || chat.archivedAt !== null) return null;
  const census = censusOf({
    chatIds: state.chats.allIds,
    terminalAgentIds: state.tuiAgents.allIds,
    artifactIds: taskArtifactIds(state),
  });
  switch (classifyTaskChat(classifiableChat(chat), census)) {
    case "bot":
      return "bots";
    case "thread": {
      // Threads groups threads under the task's live bots alone.
      const botId = threadParentId(chat);
      const bot = botId === null ? null : chatRow(state.chats.byId, botId);
      return bot !== null && bot.archivedAt === null ? "threads" : null;
    }
    case "agent":
    case "terminal-agent":
    case "artifact-chat":
      return null;
  }
}

/** A chat or terminal agent the sidebar may have a row for. */
export interface PanelRowRef {
  readonly kind: "chat" | "terminal-agent";
  readonly id: string;
}

/**
 * Whether the open task's sidebar has a row for a chat or terminal agent: a
 * bot or thread for a chat, a live terminal agent above Terminals for an
 * agent. Outside a task's session there is no sidebar, so no row.
 */
export function useTaskPanelHasRow(row: PanelRowRef): boolean {
  return useMaybeEpicStore((state) => {
    if (row.kind === "chat") return taskPanelChatList(state, row.id) !== null;
    const agents = state.tuiAgents.byId;
    return Object.hasOwn(agents, row.id) && agents[row.id].archivedAt === null;
  }, false);
}

/**
 * The bot a chat belongs to: a thread's parent, otherwise the chat itself.
 * Null while the chat's row is not loaded.
 */
export function useOwningBotChatId(chatId: string): string | null {
  return useEpicStore((state) => {
    const chat = chatRow(state.chats.byId, chatId);
    if (chat === null) return null;
    return threadParentId(chat) ?? chat.id;
  });
}
