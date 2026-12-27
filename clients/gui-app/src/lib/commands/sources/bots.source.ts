/**
 * React-aware source: one row per bot of the open task, each opening that
 * bot's tab as its row in the Bots panel does. Read from the task's live
 * projection, so a bot appears as soon as the task holds it; an archived bot
 * has no row, nor does a task's chat that is not a bot, nor the bot whose tab
 * is in front. A teammate's bot, which only the cloud lists, has none either:
 * opening one needs the task session's host, which the palette is outside of.
 * Rendered in the "Bots" group, right after Tasks. No scope
 * prefix of its own, so any prefix hides them.
 */
import { useMemo } from "react";
import { chatTreeFrontOf } from "@/components/epic-canvas/sidebar/chat-tree-bot-scope";
import { taskPanelChatList } from "@/components/task-bots/chat-rows";
import { openTaskChatRow } from "@/components/task-bots/task-panel/task-panel-open";
import { useActiveEpicProjection } from "@/lib/commands/sources/open/use-active-epic-projection";
import { displayTitle } from "@/lib/display-title";
import type {
  CommandContext,
  CommandItem,
  ReactCommandSource,
} from "@/lib/commands/types";
import { useActiveTileRef } from "@/stores/epics/canvas/canvas-selectors";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * The task's chat the tile in front shows, live or as its own published
 * copy; never a chat of another owner that shares its id.
 */
function shownTaskChatId(
  state: OpenEpicState,
  tile: EpicCanvasTileRef | null,
): string | null {
  const front = chatTreeFrontOf(tile, (chatId) =>
    Object.hasOwn(state.chats.byId, chatId)
      ? state.chats.byId[chatId].userId
      : undefined,
  );
  return front?.kind === "local" ? front.chatId : null;
}

function taskBotItems(
  taskId: string,
  state: OpenEpicState,
  front: EpicCanvasTileRef | null,
): ReadonlyArray<CommandItem> {
  const shownChatId = shownTaskChatId(state, front);
  const items: CommandItem[] = [];
  for (const chatId of state.chats.allIds) {
    if (chatId === shownChatId) continue;
    if (taskPanelChatList(state, chatId) !== "bots") continue;
    const chat = state.chats.byId[chatId];
    const name = displayTitle(chat.title, "bot");
    items.push({
      // Pins and recents are kept by id across tasks: a chat id names a chat
      // only within its task.
      id: `bot:${taskId}:${chatId}`,
      label: name,
      description: null,
      keywords: [name, "bot"],
      group: "bots",
      scope: "bots",
      shortcut: null,
      actionId: null,
      botMark: {
        taskId,
        chatId,
        appearance: chat.appearance ?? null,
      },
      run: () => {
        openTaskChatRow(taskId, chat, null);
      },
      subpage: null,
    });
  }
  return items;
}

function useBotsItems(ctx: CommandContext): ReadonlyArray<CommandItem> {
  const taskId = ctx.activeEpicId;
  const state = useActiveEpicProjection(taskId);
  const front = useActiveTileRef(ctx.activeTabId ?? undefined);
  return useMemo<ReadonlyArray<CommandItem>>(
    () =>
      taskId === null || state === null
        ? []
        : taskBotItems(taskId, state, front),
    [taskId, state, front],
  );
}

export const botsSource: ReactCommandSource = {
  id: "bots",
  useItems: useBotsItems,
};
