import { displayTitle } from "@/lib/display-title";
import type { TilePaneRole } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { ChatsSlice } from "@/stores/epics/open-epic/types";
import {
  classifiableChat,
  classifyTaskChat,
  isSettledBot,
  type TaskChatCensus,
} from "./classify-task-chat";
import { newestSettledBotId } from "./newest-settled-bot";
import { taskChatTileRef } from "./open-task-pane";

/**
 * The bot chat to open when a task has no saved layout, as
 * {@link taskChatTileRef} opens it: the one most recently updated, or none.
 * The task's other bots stay in the panel's Bots list. Archived chats, every
 * other role and a bot whose role rests on a parent the task has not shown
 * yet stay out.
 */
export function landingBotTiles(args: {
  readonly taskId: string;
  readonly chats: ChatsSlice;
  /** The whole task's census, which reads each chat's role. */
  readonly census: TaskChatCensus;
  readonly sessionHostId: string;
}): ReadonlyArray<EpicCanvasTileRef> {
  const botId = newestSettledBotId(args.chats, args.census);
  if (botId === null) return [];
  const chat = args.chats.byId[botId];
  return [
    taskChatTileRef({
      taskId: args.taskId,
      chatId: botId,
      name: displayTitle(chat.title, "bot"),
      ownerHostId: chat.hostId,
      ownerUserId: chat.userId,
      sessionHostId: args.sessionHostId,
    }),
  ];
}

/**
 * The pane each of a task's chats makes in a layout saved before bots and
 * threads panes: `bots` for a bot, by the rule {@link landingBotTiles} opens
 * them by, `threads` for a thread, and `null` for anything else (a child
 * agent's chat, an artifact's, one the task has no row for).
 */
export function legacyTaskPaneRoles(args: {
  readonly chats: ChatsSlice;
  /** The whole task's census, which reads each chat's role. */
  readonly census: TaskChatCensus;
}): (chatId: string) => TilePaneRole | null {
  const { census } = args;
  return (chatId) => {
    if (!Object.hasOwn(args.chats.byId, chatId)) return null;
    const chat = classifiableChat(args.chats.byId[chatId]);
    if (isSettledBot(chat, census)) return "bots";
    return classifyTaskChat(chat, census) === "thread" ? "threads" : null;
  };
}
