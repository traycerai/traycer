import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import { taskChatTileRef } from "@/lib/bots-in-tasks/open-task-pane";
import {
  chatPowersIn,
  readChatPowersFacts,
} from "@/lib/bots-in-tasks/use-chat-powers";
import { displayTitle } from "@/lib/display-title";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import {
  isPublishedChatTileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

/** The tab a task's bot opens as: its live chat, or its published copy. */
export function botTileRef(
  taskId: string,
  bot: TaskChatRow,
  sessionHostId: string,
): EpicCanvasTileRef {
  return taskChatTileRef({
    taskId,
    chatId: bot.id,
    name: displayTitle(bot.title, "bot"),
    ownerHostId: bot.hostId,
    ownerUserId: bot.userId,
    sessionHostId,
  });
}

/**
 * Whether the person's message box in the task's bot `bot` would take what is
 * put in it, read now: the person's own bot, not on its way to another
 * computer, open to people as the task sees it (an older computer's bot is
 * not), opening as its live chat rather than its published copy, and not
 * refused by its own host where its chat is already open here. A bot nothing
 * has refused stays eligible.
 */
export function botTakesMessageNow(
  taskId: string,
  bot: TaskChatRow,
  sessionHostId: string,
): boolean {
  if (!bot.ownedByViewer || bot.pendingMove) return false;
  const task = getOpenEpicRegistry().peek(taskId);
  if (task === null) return false;
  const laneHostId = getEpicSessionHandleHostId(task);
  const powers = chatPowersIn(
    task.store.getState(),
    { chatId: bot.id, hostId: bot.hostId },
    laneHostId,
    readChatPowersFacts(bot.id, bot.hostId, laneHostId),
  );
  if (powers !== "full") return false;
  if (isPublishedChatTileRef(botTileRef(taskId, bot, sessionHostId))) {
    return false;
  }
  const session = getChatSessionRegistry().peek(
    taskId,
    bot.id,
    bot.hostId ?? sessionHostId,
  );
  if (session === null) return true;
  if (session.readOnlyPool === true) return false;
  const answer = session.store.getState().personWrite;
  return answer === null || answer.refusal === null;
}
