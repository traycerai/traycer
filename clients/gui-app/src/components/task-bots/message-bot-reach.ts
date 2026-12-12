import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  answersAsAgent,
  chatReadOnlyReasonAnswered,
} from "@/components/epic-canvas/renderers/chat-read-only-reason-context";
import { taskBotRows } from "@/components/task-bots/message-bot-about-chat";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import { readHostRefusesEpicStore } from "@/hooks/chats/use-host-refuses-epic-store";
import { taskChatTileRef } from "@/lib/bots-in-tasks/open-task-pane";
import {
  chatPowersIn,
  readChatPowersFacts,
  statedKindOn,
} from "@/lib/bots-in-tasks/use-chat-powers";
import { displayTitle } from "@/lib/display-title";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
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
 * The open task's bot `botId` as it is now, when it is one the person could
 * write to: a live bot of the task, the person's own and not on its way to
 * another computer. `null` otherwise, an archived one included.
 */
export function currentOwnBot(
  taskId: string,
  botId: string,
): TaskChatRow | null {
  const task = getOpenEpicRegistry().peek(taskId);
  if (task === null) return null;
  const bot = taskBotRows(task.store.getState()).find(
    (row) => row.id === botId,
  );
  if (bot === undefined || !bot.ownedByViewer || bot.pendingMove) return null;
  return bot;
}

/**
 * Whether the message box of the task's bot `botId` would take what is put in
 * it, read now from the bot's current row. Its chat tile closes its box by
 * the same reads, made here on every session of the chat this app holds,
 * whichever tab owns it:
 * - the chat's powers in the task (an older computer's bot is not open);
 * - its own host's answer to a person's write: a refusal, or an answer that
 *   it is an agent's chat (`answersAsAgent`, `chatReadOnlyReasonAnswered`);
 * - a session that reads a read-only copy from the pool;
 * - a published copy: a tab of the bot open as one, or its computer known to
 *   refuse the task's store, for which the canvas shows that copy even in a
 *   live tab.
 * A bot nothing has refused stays eligible, its chat open or not.
 */
export function botTakesMessageNow(
  taskId: string,
  botId: string,
  sessionHostId: string,
): boolean {
  const task = getOpenEpicRegistry().peek(taskId);
  if (task === null) return false;
  const bot = currentOwnBot(taskId, botId);
  if (bot === null) return false;
  const state = task.store.getState();
  const laneHostId = getEpicSessionHandleHostId(task);
  const chat = { chatId: bot.id, hostId: bot.hostId };
  const powers = chatPowersIn(
    state,
    chat,
    laneHostId,
    readChatPowersFacts(bot.id, bot.hostId, laneHostId),
  );
  if (powers !== "full") return false;
  if (readHostRefusesEpicStore(bot.hostId, taskId)) return false;
  const hostId = bot.hostId ?? sessionHostId;
  if (hasPublishedTab(taskId, bot.id, hostId)) return false;
  const statedAgent = statedKindOn(state, chat, laneHostId) === "agent";
  return botSessions(taskId, bot.id, hostId).every((session) => {
    if (session.readOnlyPool === true) return false;
    const conversation = session.store.getState();
    const answer = conversation.personWrite;
    if (statedAgent || answersAsAgent(answer)) return false;
    return (
      chatReadOnlyReasonAnswered(powers, answer, {
        live: true,
        mayAct: conversation.access?.canAct === true,
        hostId,
        onLaneHost: hostId === laneHostId,
      }) === null
    );
  });
}

/**
 * Every session of the task's chat `chatId` this app holds on `hostId` or
 * read from the pool, whether keyed by the chat or by a tab of it.
 */
export function botSessions(
  taskId: string,
  chatId: string,
  hostId: string,
): ReadonlyArray<ChatSessionStoreHandle> {
  const registry = getChatSessionRegistry();
  const hostIds = hostId === POOL_HOST_ID ? [hostId] : [hostId, POOL_HOST_ID];
  return hostIds.flatMap((id) =>
    registry
      .listHandlesForHost(taskId, id)
      .filter((session) => session.chatId === chatId),
  );
}

/** Whether a tab of the task shows the chat `chatId` of `hostId` as its published copy. */
function hasPublishedTab(
  taskId: string,
  chatId: string,
  hostId: string,
): boolean {
  const canvasStore = useEpicCanvasStore.getState();
  const tabId = canvasStore.resolveTabIdForEpic(taskId);
  if (tabId === null) return false;
  const canvas = canvasStore.canvasByTabId[tabId];
  if (canvas === undefined) return false;
  return Object.values(canvas.tilesByInstanceId).some(
    (ref) =>
      ref !== undefined &&
      isPublishedChatTileRef(ref) &&
      ref.chatId === chatId &&
      ref.ownerHostId === hostId,
  );
}
