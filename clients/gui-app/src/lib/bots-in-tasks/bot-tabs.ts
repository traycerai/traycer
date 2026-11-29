import { DEFAULT_EPIC_NODE_NAMES } from "@/lib/artifacts/node-display";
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
 * Bot chats to open when a task has no saved layout, each as
 * {@link taskChatTileRef} opens it.
 *
 * Most recently updated first, so the caller can make that tab active and
 * leftmost. Archived chats, every other role and a bot whose role rests on a
 * parent the task has not shown yet stay out.
 */
export function landingBotTiles(args: {
  readonly taskId: string;
  readonly chats: ChatsSlice;
  readonly terminalAgentIds: ReadonlyArray<string>;
  readonly artifactIds: ReadonlyArray<string>;
  readonly sessionHostId: string;
}): ReadonlyArray<EpicCanvasTileRef> {
  const census = censusOf({
    chatIds: args.chats.allIds,
    terminalAgentIds: args.terminalAgentIds,
    artifactIds: args.artifactIds,
  });
  const records: ClassifiableTaskChat[] = [];
  for (const id of args.chats.allIds) {
    if (!Object.hasOwn(args.chats.byId, id)) continue;
    records.push(classifiableChat(args.chats.byId[id]));
  }
  const tiles: EpicCanvasTileRef[] = [];
  for (const bot of settledBotsForPane(records, census)) {
    if (!Object.hasOwn(args.chats.byId, bot.id)) continue;
    const chat = args.chats.byId[bot.id];
    tiles.push(
      taskChatTileRef({
        taskId: args.taskId,
        chatId: bot.id,
        name:
          chat.title.length === 0 ? DEFAULT_EPIC_NODE_NAMES.chat : chat.title,
        ownerHostId: chat.hostId,
        ownerUserId: chat.userId,
        sessionHostId: args.sessionHostId,
      }),
    );
  }
  return tiles;
}

/**
 * The pane each of a task's chats makes in a layout saved before bots and
 * threads panes: `bots` for a bot, by the rule {@link landingBotTiles} opens
 * them by, `threads` for a thread, and `null` for anything else (a child
 * agent's chat, an artifact's, one the task has no row for).
 */
export function legacyTaskPaneRoles(args: {
  readonly chats: ChatsSlice;
  readonly terminalAgentIds: ReadonlyArray<string>;
  readonly artifactIds: ReadonlyArray<string>;
}): (chatId: string) => TilePaneRole | null {
  const census = censusOf({
    chatIds: args.chats.allIds,
    terminalAgentIds: args.terminalAgentIds,
    artifactIds: args.artifactIds,
  });
  return (chatId) => {
    if (!Object.hasOwn(args.chats.byId, chatId)) return null;
    const chat = classifiableChat(args.chats.byId[chatId]);
    if (isSettledBot(chat, census)) return "bots";
    return classifyTaskChat(chat, census) === "thread" ? "threads" : null;
  };
}
