import { displayTitle } from "@/lib/display-title";
import type { TilePaneRole } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { ChatsSlice } from "@/stores/epics/open-epic/types";
import {
  censusOf,
  classifiableChat,
  classifyTaskChat,
  isSettledBot,
  settledBotsForPane,
  type ClassifiableTaskChat,
} from "./classify-task-chat";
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
  readonly artifactIds: ReadonlyArray<string>;
  readonly uncheckedChatIds: ReadonlyArray<string>;
  readonly sessionHostId: string;
}): ReadonlyArray<EpicCanvasTileRef> {
  const census = censusOf({
    chatIds: args.chats.allIds,
    artifactIds: args.artifactIds,
    uncheckedChatIds: args.uncheckedChatIds,
  });
  const records: ClassifiableTaskChat[] = [];
  for (const id of args.chats.allIds) {
    if (!Object.hasOwn(args.chats.byId, id)) continue;
    records.push(classifiableChat(args.chats.byId[id]));
  }
  const newest = settledBotsForPane(records, census).find((bot) =>
    Object.hasOwn(args.chats.byId, bot.id),
  );
  if (newest === undefined) return [];
  const chat = args.chats.byId[newest.id];
  return [
    taskChatTileRef({
      taskId: args.taskId,
      chatId: newest.id,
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
  readonly artifactIds: ReadonlyArray<string>;
  readonly uncheckedChatIds: ReadonlyArray<string>;
}): (chatId: string) => TilePaneRole | null {
  const census = censusOf({
    chatIds: args.chats.allIds,
    artifactIds: args.artifactIds,
    uncheckedChatIds: args.uncheckedChatIds,
  });
  return (chatId) => {
    if (!Object.hasOwn(args.chats.byId, chatId)) return null;
    const chat = classifiableChat(args.chats.byId[chatId]);
    if (isSettledBot(chat, census)) return "bots";
    return classifyTaskChat(chat, census) === "thread" ? "threads" : null;
  };
}
