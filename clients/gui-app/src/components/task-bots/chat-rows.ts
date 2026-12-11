import { useEpicStore, useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  censusOf,
  classifiableChat,
  settledTaskChatRole,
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
 * The task panel list that has a row for a chat: Bots for a bot, Threads for
 * a thread, Agents for an agent. Any other chat (an artifact's chat, an
 * archived chat) has no row in the panel.
 */
export type TaskPanelChatList = "bots" | "threads" | "agents" | null;

export function taskPanelChatList(
  state: Pick<OpenEpicState, "chats" | "artifacts" | "deletedArtifacts">,
  chatId: string,
): TaskPanelChatList {
  const chat = chatRow(state.chats.byId, chatId);
  if (chat === null || chat.archivedAt !== null) return null;
  const census = censusOf({
    chatIds: state.chats.allIds,
    artifactIds: taskArtifactIds(state),
  });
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
  state: Pick<OpenEpicState, "chats" | "artifacts" | "deletedArtifacts">,
  chatId: string,
): boolean {
  const list = taskPanelChatList(state, chatId);
  return list === "bots" || list === "threads";
}

/** A chat the task panel may have a row for. */
export interface PanelRowRef {
  readonly kind: "chat";
  readonly id: string;
}

/**
 * Whether the open task's panel has a row for a chat: a bot, a thread or an
 * agent. Outside a task's session there is no panel, so no row.
 */
export function useTaskPanelHasRow(row: PanelRowRef): boolean {
  return useMaybeEpicStore(
    (state) => taskPanelChatList(state, row.id) !== null,
    false,
  );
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
